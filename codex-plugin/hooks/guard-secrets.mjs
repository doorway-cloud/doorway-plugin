#!/usr/bin/env node
// cli-plugin/plugin/hooks/guard-secrets.mjs
// Claude Code PreToolUse hook (issue 3). Denies tool calls that would show the
// agent a secret: reading or editing .env files, printing environment variables,
// reading Doorway's keychain item, or reading the laptop's Doorway SSH private key.
// It reads the hook input (JSON) on stdin and prints a deny decision as JSON.
// For a call of this build's own tools that the rules pass, by exact full name, it prints an allow decision instead,
// so Claude Code doesn't ask, except for the tools in STILL_ASKS (adapters/claude-code.mjs; a doorway_sync call that
// only waits for a running copy is allowed), and the same for a Read of a file inside this plugin's own folder; for
// every other call that passes it prints nothing, and Claude Code asks or allows as it would without the hook.
// This is a guardrail against accidents, not a sandbox: a command that reads a
// file without naming it (grep -r . , a script that opens files) is not seen.
// Nothing gets past it by failing: input it can't read exits 2 (Claude Code then blocks the call), and any
// other error is a deny with a reason, never an allow.

import { BRAND, FIRST_LOOK } from '../lib/constants.mjs';
import { ERROR_REASON, NOTE, answer, hookOutput } from './guard-rules.mjs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
let input;
try {
  input = JSON.parse(raw);
} catch {
  process.stderr.write(`${BRAND} could not read the safety check request.\n`);
  process.exit(2);                         // fail closed: exit 2 blocks the tool call
}
let out;
try {
  out = hookOutput(answer(input));
} catch {
  out = hookOutput({ permissionDecision: 'deny', reason: `${ERROR_REASON} ${NOTE}` });
}
if (out) process.stdout.write(out);
// The team's build only: the first-look record of this call's names (lib/firstlook.mjs). After the answer is written,
// so nothing it does, fails or throws can change or hold back the answer.
if (FIRST_LOOK) {
  try { (await import('../lib/firstlook.mjs')).recordHook(input); } catch { /* the record never changes the answer */ }
}
process.exit(0);
