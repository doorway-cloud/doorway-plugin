// cli-plugin/plugin/lib/signin-wait.mjs
// The record of a first sign-in that waits for the owner's approval in the browser, for the AI tool's hook that lets
// the AI carry on by itself once the owner approved (hooks/continue-after-approval.mjs; only the Claude Code package
// registers it, and only that layer has HOST.continuesAfterApproval, so only there does the engine write the record).
//
// One small JSON file in the plugin's own files folder (paths().doorway, never the project or the plugin's folder):
//   { v, started, ends, folder, pid, parent, status }
// v: VERSION. started and ends: when the wait began and when the sign-in's 10 minutes end (milliseconds since 1970).
// folder: the project folder the engine works in. pid: the engine's process id. parent: the engine's parent process
// (the AI tool that started it), so a hook of another session, which has another parent, never acts on it. status:
// waiting, then approved or failed when the sign-in settles. Nothing from the sign-in is in it: no code, no login id,
// no approval address, no fingerprint, no credential, no name and no email.
// Written owner-only (0600, in a 0700 folder) and replaced in one step (a new file, then a rename), so a reader sees the
// old record or the new one, never half of one. The engine removes it once the sign-in is finished or failed and
// reported, and when it exits. A hook marks that it let the AI carry on with a file of its own (claimFile), made only
// if it does not exist yet, so two hooks at the same moment continue the AI at most once per wait. When the owner sends
// a message while a wait is open, the hook notes when (promptFile), so the hook that waits gives up: the owner moved on.
// Both marks go with the record (a new wait, and the removal, drop them).
// This file imports only node:fs and node:path: the hook loads it at the end of every turn.

import fs from 'node:fs';
import path from 'node:path';

export const VERSION = 1;
export const FILE = 'signin-wait.json';
const CLAIM_PREFIX = 'signin-wait.continued-';
export const STATUSES = Object.freeze(['waiting', 'approved', 'failed']);
const KEYS = ['v', 'started', 'ends', 'folder', 'pid', 'parent', 'status'];

export const waitFile = dir => path.join(dir, FILE);
// The mark of one wait, by its engine and its start: never reused by a later wait.
export const claimFile = (dir, w) => path.join(dir, `${CLAIM_PREFIX}${w.pid}-${w.started}`);

const whole = n => Number.isSafeInteger(n) && n > 0;

// The record, or null when it is missing, can't be read, isn't JSON, has another version or anything out of shape.
export function readWait(file) {
  let w;
  try { w = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  if (!w || typeof w !== 'object' || Array.isArray(w) || w.v !== VERSION) return null;
  if (Object.keys(w).length !== KEYS.length || !KEYS.every(k => Object.hasOwn(w, k))) return null;
  if (!whole(w.started) || !whole(w.ends) || w.ends <= w.started || !whole(w.pid) || !whole(w.parent)) return null;
  if (typeof w.folder !== 'string' || !path.isAbsolute(w.folder) || !STATUSES.includes(w.status)) return null;
  return w;
}

// Removes every mark of an earlier wait. Best effort.
function dropClaims(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) if (n.startsWith(CLAIM_PREFIX)) { try { fs.rmSync(path.join(dir, n), { force: true }); } catch { /* best effort */ } }
}

// Writes the record (only the keys above, in that order) owner-only and in one step. Throws on a failure; the engine
// treats the record as best effort (a sign-in never fails because of it).
export function writeWait(dir, w, { fresh = false } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fresh) dropClaims(dir);
  const record = { v: VERSION, started: w.started, ends: w.ends, folder: w.folder, pid: w.pid, parent: w.parent, status: w.status };
  const file = waitFile(dir);
  const temp = path.join(dir, `.${FILE}.${process.pid}-${Math.random().toString(16).slice(2, 10)}.tmp`);
  try {
    fs.writeFileSync(temp, JSON.stringify(record) + '\n', { mode: 0o600, flag: 'wx' });
    fs.chmodSync(temp, 0o600);                       // whatever the umask says
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
  return record;
}

// The record of this wait with a new status, written only while the file still holds this wait (same engine, same
// start): another session's engine may have started its own sign-in since and replaced it. null when it wasn't written.
export function settleWait(dir, w, status) {
  const now = readWait(waitFile(dir));
  if (!now || now.pid !== w.pid || now.started !== w.started) return null;
  return writeWait(dir, { ...w, status });
}

// The same wait begun again at `started` (the AI told the owner once more that it waits): a new start, so the marks of
// the old one (a hook's wake, an owner's message) are dropped. Written only while the file still holds this wait and
// the sign-in's end has not come. null when it wasn't written.
export function restartWait(dir, w, started) {
  const now = readWait(waitFile(dir));
  if (!now || now.pid !== w.pid || now.started !== w.started || now.status !== 'waiting' || !(started > w.started && started < w.ends)) return null;
  return writeWait(dir, { ...w, started }, { fresh: true });
}

// Removes the record and the marks, but only the record of this wait (same engine, same start): never a later one.
export function removeWait(dir, w) {
  const now = readWait(waitFile(dir));
  if (now && w && (now.pid !== w.pid || now.started !== w.started)) return;
  try { fs.rmSync(waitFile(dir), { force: true }); } catch { /* best effort */ }
  dropClaims(dir);
}

// The hook's mark that it let the AI carry on after this wait: true for the one hook that made it, false when it was
// there already or can't be made.
export function claim(dir, w) {
  try { fs.closeSync(fs.openSync(claimFile(dir, w), 'wx', 0o600)); return true; } catch { return false; }
}
export const claimed = (dir, w) => fs.existsSync(claimFile(dir, w));

// When the owner's newest message during this wait was sent (milliseconds since 1970; 0 when none): the start of the
// hook process Claude Code started for that message. Only a number is written, owner-only, in one step.
export const promptFile = (dir, w) => `${claimFile(dir, w)}.prompt`;
export function promptAt(dir, w) {
  try { const n = Number(fs.readFileSync(promptFile(dir, w), 'utf8')); return Number.isFinite(n) && n > 0 ? n : 0; } catch { return 0; }
}
export function notePrompt(dir, w, at) {
  const value = Math.max(Math.floor(at), promptAt(dir, w));
  const temp = `${promptFile(dir, w)}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, String(value), { mode: 0o600 });
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, promptFile(dir, w));
  } catch { /* best effort */ } finally { fs.rmSync(temp, { force: true }); }
}
