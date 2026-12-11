#!/usr/bin/env node
// cli-plugin/plugin/hooks/guard-secrets.mjs
// Claude Code PreToolUse hook (issue 3). Denies tool calls that would show the
// agent a secret: reading or editing .env files, printing environment variables,
// reading Doorway's keychain item, or reading the laptop's Doorway SSH private key.
// It reads the hook input (JSON) on stdin and prints a deny decision as JSON.
// This is a guardrail against accidents, not a sandbox: a command that reads a
// file without naming it (grep -r . , a script that opens files) is not seen.
// Nothing gets past it by failing: input it can't read exits 2 (Claude Code then blocks the call), and any
// other error is a deny with a reason.

import { FIRST_LOOK } from '../lib/constants.mjs';
import { ERROR_REASON, NOTE, decide } from './guard-rules.mjs';

const deny = reason => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `${reason} ${NOTE}` } }));

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
let input;
try {
  input = JSON.parse(raw);
} catch {
  process.stderr.write('Doorway guard: could not read the hook input\n');
  process.exit(2);                         // fail closed: exit 2 blocks the tool call
}
let reason;
try {
  reason = decide(input);
} catch {
  reason = ERROR_REASON;
}
if (reason) deny(reason);
// The team's build only: the first-look record of this call's names (lib/firstlook.mjs). After the answer is written,
// so nothing it does, fails or throws can change or hold back the answer.
if (FIRST_LOOK) {
  try { (await import('../lib/firstlook.mjs')).recordHook(input); } catch { /* the record never changes the answer */ }
}
process.exit(0);
