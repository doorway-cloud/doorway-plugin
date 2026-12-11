// cli-plugin/plugin/hooks/guard-rules.mjs
// The rules behind guard-secrets.mjs, kept apart so tests can call them. The rules live in parts under rules/
// (secret paths, the POSIX and PowerShell shells, the sign-in stores, the decision) and Claude Code's hook input
// is read by adapters/claude-code.mjs; this file puts them together under the names the hook and tests use.
// Each function returns a reason string to deny the tool call, or null.

import { normalise } from './adapters/claude-code.mjs';
import { decideCall } from './rules/decide.mjs';
import { commandProblem as posixCommandProblem } from './rules/shell-posix.mjs';

export { OWN_TOOLS } from './adapters/claude-code.mjs';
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
