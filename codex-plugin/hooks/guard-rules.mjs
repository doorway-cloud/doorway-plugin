// cli-plugin/plugin/hooks/guard-rules.mjs
// The rules behind guard-secrets.mjs, kept apart so tests can call them. The rules live in parts under rules/
// (secret paths, the POSIX and PowerShell shells, the sign-in stores, the decision) and Claude Code's hook input
// is read by adapters/claude-code.mjs; this file puts them together under the names the hook and tests use.
// Each function returns a reason string to deny the tool call, or null; answer() gives the hook its whole decision.

import { brandText } from '../lib/constants.mjs';
import { ALLOW_REASON, READ_ALLOW_REASON, normalise, ownToolAllowed, pluginReadAllowed } from './adapters/claude-code.mjs';
import { decideCall, refusalText } from './rules/decide.mjs';
import { commandProblem as posixCommandProblem } from './rules/shell-posix.mjs';

export { ALLOW_REASON, OWN_TOOLS, READ_ALLOW_REASON, STILL_ASKS, ownToolAllowed, pluginReadAllowed, pluginRoot } from './adapters/claude-code.mjs';
export { NOTE } from './rules/decide.mjs';
export { SECRET_NAMES, isSecretName, isSecretPath } from './rules/paths.mjs';
export { keychainNameProblem, nameWord } from './rules/store-darwin.mjs';

export const ERROR_REASON = 'The Doorway guard could not check this call, so it is refused.';

// A shell command checked with the POSIX rules and every sign-in store's rules (rules/stores.mjs).
export function commandProblem(command) {
  return posixCommandProblem(command);
}

// Never lets an error out: a call the rules can't check is refused, with a reason.
export function decide(input) {
  try {
    return decideCall(normalise(input));
  } catch {
    return ERROR_REASON;
  }
}

// What the hook prints for a call: Claude Code's deny decision when the rules found a problem (or failed), its allow
// decision only when they found none and the call is one of this build's own tools that need no question
// (ownToolAllowed) or a Read of this plugin's own files (pluginReadAllowed), else null (nothing printed: Claude Code
// asks or allows as it would without the hook). check and root: only tests give them, in place of decide and the
// plugin's own folder. Never lets an error out, and an error never allows.
export function answer(input, { check = decide, hostId, root } = {}) {
  let reason;
  try {
    reason = check(input);
  } catch {
    reason = ERROR_REASON;
  }
  if (reason) return { permissionDecision: 'deny', reason: refusalText(reason) };
  try {
    if (reason === null && ownToolAllowed(input, hostId)) return { permissionDecision: 'allow', reason: ALLOW_REASON };
    if (reason === null && pluginReadAllowed(input, hostId, root)) return { permissionDecision: 'allow', reason: READ_ALLOW_REASON };
  } catch { /* no allow */ }
  return null;
}

// Claude Code's PreToolUse output for an answer, as one JSON text, or '' for none.
export function hookOutput(a) {
  if (!a) return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: a.permissionDecision, permissionDecisionReason: brandText(a.reason) } });
}
