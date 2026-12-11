// cli-plugin/plugin/hooks/rules/store-darwin.mjs
// The macOS keychain, where Doorway keeps its sign-in: the security command's verbs that read, write or delete a
// password item or dump a keychain, and the item's own names next to them.

import { KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE } from '../../lib/constants.mjs';

export const REASON = 'This command reads keychain items, where Doorway keeps its sign-in.';

// Reading, writing or deleting a password item, and dumping a keychain. Code-signing lookups (find-identity,
// find-certificate) show no secret and run in many projects, so they pass.
export const KEYCHAIN_VERBS = '(?:find|add|delete|set)-(?:generic|internet)-password(?:-partition-list)?|dump-keychain';
export const KEYCHAIN = new RegExp(`^(\\S*\\/)?security\\s+(-[a-z]\\s+)*(-i\\b|-p\\b|export\\b|${KEYCHAIN_VERBS})`);
// "security" and a verb that reads or deletes keychain items anywhere in one command, however it is wrapped.
// Two searches rather than one pattern with [\s\S]* between them, which took time growing with the square of
// the command's length (50,000 words "security" took 19 seconds).
const VERB = new RegExp(KEYCHAIN_VERBS);
export const KEYCHAIN_ANYWHERE = Object.freeze({ test: command => /\bsecurity\b/.test(command) && VERB.test(command) });

// A name as a word of its own: not preceded by a word character, ".", "/" or "-" (except -s or -a, the options
// that take it) and not followed by a word character or "-". So ~/.NAME/ (the files folder), NAME-x (an ssh
// alias), NAME_login (a tool name) and ~/doorway-cli-plugin (a checkout) don't count, while -s NAME, -sNAME,
// "NAME", {NAME,}, NAME, NAME> and `echo NAME` do.
export function nameWord(name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:(?<![\\w./-])|(?<=-[as]))${escaped}(?![\\w-])`);
}

// The keychain item's service or account name as a word, together with the word security or with any
// generic-password verb (which a glob such as secur?ty or ${X}urity can't hide), in one command: denied.
export function keychainNameProblem(command, { service = KEYCHAIN_SERVICE, account = KEYCHAIN_ACCOUNT } = {}) {
  if (typeof command !== 'string' || !/\bsecurity\b|generic-password/.test(command)) return null;
  return [service, account].some(n => nameWord(n).test(command)) ? REASON : null;
}

// Checks on the whole command text, in this order.
export function commandProblem(command) {
  const name = keychainNameProblem(command);
  if (name) return name;
  return KEYCHAIN_ANYWHERE.test(command) ? REASON : null;
}

// Checks on one simple command, wrappers stripped.
export const segmentProblem = s => (KEYCHAIN.test(s) ? REASON : null);
