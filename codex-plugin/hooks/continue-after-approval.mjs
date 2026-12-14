#!/usr/bin/env node
// cli-plugin/plugin/hooks/continue-after-approval.mjs
// Claude Code hook (Stop and UserPromptSubmit, both in the background): after the AI ended its turn with the sign-in
// code ("I carry on by myself once you have approved"), it waits for the owner's approval in the browser and then wakes
// the session, so the owner need not come back and say "approved". It only ever speeds up what the owner would have
// typed.
//
// This hook FAILS OPEN on purpose, the opposite of the guard hook (guard-secrets.mjs): it must never trap or disturb a
// session. Whatever goes wrong (no record, a record it can't read, a record of another session, the sign-in failed or
// ran out of time, the owner moved on, any error), it exits 0 with no output and nothing happens.
//
// How Claude Code runs it (hooks.json; code.claude.com/docs/en/hooks, "Run hooks in the background"):
//   - Stop, with asyncRewake: Claude Code starts it and ends the turn at once; the prompt stays free and nothing is
//     drawn (no statusMessage: on an ordinary turn end there is nothing to say). When it exits with code 2, Claude Code
//     wakes the idle session and gives the AI its stderr as a system reminder: OUR fixed sentence (REASON). Exit 0
//     wakes nothing. Claude Code still enforces the timeout of an asyncRewake hook (TIMEOUT_S).
//   - UserPromptSubmit, with async: when the owner sends a message while a wait of this session is open, the owner has
//     answered or moved on, so the hook notes when (lib/signin-wait.mjs notePrompt), and no Stop hook wakes the session
//     for that wait any more (the one waiting, and those of later turns). A wake minutes later in the middle of other
//     work is never right.
//
// It runs at the end of EVERY turn and at every message of every session, so the usual case is the fast one: no record
// of a waiting sign-in (lib/signin-wait.mjs), and it exits at once. The Stop hook waits only when all of these hold:
//   - the input is JSON and stop_hook_active is not true,
//   - Claude Code runs with a person (CLAUDE_CODE_SESSION_ATTENDED is not "0"; when that is unset, CLAUDE_CODE_ENTRYPOINT
//     is not "sdk-cli"): `claude -p` kills background hooks at its end anyway,
//   - the record is this version and says waiting or approved, its end has not passed, its engine is alive and was
//     started by the same Claude Code process as this hook (the record's parent), and its folder is this session's
//     (the input's cwd, or CLAUDE_PROJECT_DIR),
//   - nothing handled this wait yet: no wake, and no message of the owner's since the wait began.
// While it waits it reads the record four times a second, until approved (then it wakes the session), failed, gone or
// replaced, handled, the engine or its Claude Code gone, the sign-in's end, or BUDGET_MS (a margin before the timeout).
// Nothing read from the record or the input is ever printed.

import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { BRAND, paths } from '../lib/constants.mjs';
import { claim, claimed, notePrompt, promptAt, readWait, waitFile } from '../lib/signin-wait.mjs';

export const REASON = `The owner approved the ${BRAND} sign-in in the browser. Call doorway_login again now and carry on with the deploy steps.`;
export const WAKE_EXIT = 2;                       // asyncRewake: exit code 2 wakes the session with stderr
export const TIMEOUT_S = 900;                     // hooks.json's Stop timeout for this hook (a test keeps the two the same)
export const BUDGET_MS = (TIMEOUT_S - 30) * 1000;  // stop waiting 30 seconds before Claude Code would stop the hook
export const POLL_MS = 250;

// Is a person there? In `claude -p` Claude Code gives its hooks CLAUDE_CODE_SESSION_ATTENDED=0 and
// CLAUDE_CODE_ENTRYPOINT=sdk-cli; in its terminal 1 and cli (seen with Claude Code 2.1.346; neither is documented).
export function attended(env = process.env) {
  if (env.CLAUDE_CODE_SESSION_ATTENDED !== undefined) return env.CLAUDE_CODE_SESSION_ATTENDED !== '0';
  return env.CLAUDE_CODE_ENTRYPOINT !== 'sdk-cli';
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a !== '' && path.resolve(a) === path.resolve(b);
const ours = (w, input, env, parent) => w.parent === parent && (same(w.folder, input.cwd) || same(w.folder, env.CLAUDE_PROJECT_DIR));
const sameWait = (a, b) => a.pid === b.pid && a.started === b.started;
const open = w => w && (w.status === 'waiting' || w.status === 'approved');
// The owner sent a message after this wait began: they answered or moved on, so no wake for it, now or later. The
// message that opened the wait came before it (a real model takes a second or more to call doorway_login). Should
// Claude Code start that message's background hook late, the session is simply not woken: the owner says "approved",
// as the closing sentence asks, which is today's way.
const spoken = (dir, w) => promptAt(dir, w) > w.started;

// What the hook does for one input: REASON when the session is to be woken (Stop only), else ''. dir: the plugin's
// files folder. Everything comes in, so the tests run it in-process as well as as a process.
export async function decide(raw, { dir, env = process.env, parent = process.ppid, now = Date.now, since = performance.timeOrigin, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const file = waitFile(dir);
  if (!fs.existsSync(file)) return '';
  let input;
  try { input = JSON.parse(raw); } catch { return ''; }
  if (!input || typeof input !== 'object') return '';
  const first = readWait(file);
  if (!open(first) || !ours(first, input, env, parent)) return '';
  // The owner sent a message: note when (since: the start of this hook process, which Claude Code starts for the
  // message). From then on no Stop hook wakes the session for this wait (spoken), see below.
  if (input.hook_event_name === 'UserPromptSubmit') { notePrompt(dir, first, since); return ''; }
  if (input.hook_event_name !== 'Stop' || input.stop_hook_active === true || !attended(env)) return '';
  const start = now();
  if (start >= first.ends || !alive(first.pid) || claimed(dir, first) || spoken(dir, first)) return '';
  const deadline = Math.min(first.ends, start + BUDGET_MS);
  for (let w = first; ; ) {
    if (w.status === 'approved') return !spoken(dir, w) && claim(dir, w) ? REASON : '';
    if (w.status !== 'waiting' || now() >= deadline || !alive(w.pid) || !alive(parent) || claimed(dir, w) || spoken(dir, w)) return '';
    await sleep(POLL_MS);
    const next = readWait(file);
    if (!next || !sameWait(next, first)) return '';     // finished and reported, or a new sign-in: not this hook's
    w = next;
  }
}

// Started by Claude Code (not imported by a test).
const startedDirectly = (() => { try { return fs.realpathSync(process.argv[1] || '') === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (startedDirectly) {
  let out = '';
  try {
    let raw = '';
    for await (const chunk of process.stdin) raw += chunk;
    out = await decide(raw, { dir: paths().doorway });
  } catch { out = ''; }
  if (out) {
    process.stderr.write(out);
    process.exitCode = WAKE_EXIT;
  } else process.exitCode = 0;
}
