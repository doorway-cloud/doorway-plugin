// cli-plugin/plugin/lib/sync/leave-outs.mjs
// What the engine's own copy leaves out, as code (design rules 12 to 14): the names the guard calls secret, this
// build's key and sign-in file names and .git always and first; then the build folders of today's list
// (SYNC_EXCLUDES), which the caller may bring along one by one; then the caller's own plain names, each as its own
// --exclude=/<name>/ argument. No text from the caller ever becomes an option, an include or a filter rule.

import { FILES_DIR, MOVED_FROM } from '../constants.mjs';
import { SYNC_EXCLUDES } from '../sshconfig.mjs';

// The names of this build's files folder and of the folder an older build used. The real one is never inside a
// project (project.mjs refuses a project that holds it), so a folder of that name in a project is a copy of it, and
// it may hold the sign-in file where the sign-in is a file: it is left out whole. The sign-in file's own name,
// credential, is NOT left out by name: a folder or file called credential is ordinary code in many apps, and
// leaving it out would break the app on the server without a word.
export const FILES_FOLDERS = Object.freeze([FILES_DIR, MOVED_FROM].filter(Boolean));

// Always left out, in rsync's pattern words. The dot-env names cover every name the guard's isSecretPath refuses
// (.env, .env.<anything>, .envrc, <anything>.env; test/sync-tool.test.mjs checks it), and also the .example copies
// the guard allows, as today's command does. doorway_ed25519* is the key, its public half and its temporary copies.
// A pattern that ends in / leaves out only a folder of that name, wherever it is.
export const ALWAYS = Object.freeze(['.env*', '*.env', 'doorway_ed25519*', ...FILES_FOLDERS.map(n => `${n}/`), '.git']);

// The build folders of today's list, by the name `bring` uses for each, with the pattern today's command passes.
export const BUILD_FOLDERS = Object.freeze(Object.fromEntries(SYNC_EXCLUDES.filter(p => !ALWAYS.includes(p))
  .map(p => [p.replace(/^\/|\/$/g, ''), p])));
export const BRING_NAMES = Object.freeze(Object.keys(BUILD_FOLDERS));

// The same pattern in any letter case: rsync compares names letter for letter, and many disks don't, so a name
// in capitals can be the very same file. [eE] is a class every rsync's matcher reads.
export const anyCase = glob => glob.replace(/[a-z]/gi, c => (c.toLowerCase() === c.toUpperCase() ? c : `[${c.toLowerCase()}${c.toUpperCase()}]`));

// A name (the last part of a path) that ALWAYS leaves out, in any letter case: what the walk does not descend into.
const ALWAYS_RE = /^(\.env.*|.*\.env|doorway_ed25519.*|\.git)$/is;
export const alwaysLeftOut = name => ALWAYS_RE.test(name);
// A folder's name that ALWAYS leaves out, in any letter case (a file or a link of that name is copied).
export const alwaysLeftOutFolder = name => FILES_FOLDERS.some(n => n.toLowerCase() === String(name).toLowerCase());

// A build folder the copy leaves out, as rsync reads the patterns: the ones without a slash match a file or a folder
// of that name anywhere; /dist/ and /build/ only a folder at the top. rel is the path below the project with /.
export function buildFolderLeftOut(rel, isDir, bring = []) {
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  for (const [key, pattern] of Object.entries(BUILD_FOLDERS)) {
    if (bring.includes(key)) continue;
    if (pattern.startsWith('/') ? isDir && rel === key : name === pattern) return true;
  }
  return false;
}

// The caller's extra leave-outs: plain relative names of letters, digits, dot, dash and underscore, with / between
// the parts; no part may be . or .. or start with a dash. At most 50, each at most 200 characters.
export const LEAVE_OUT_RULE = 'each entry in leave_out must be a plain relative name of letters, digits, dot, dash and underscore, ' +
  'with / between folders (for example data or uploads/tmp), no part . or .. or starting with a dash; at most 50 entries';
const NAME_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

export function checkLeaveOut(list) {
  if (list === undefined || list === null) return [];
  const bad = () => new Error(`Nothing was copied: ${LEAVE_OUT_RULE}.`);
  if (!Array.isArray(list) || list.length > 50) throw bad();
  for (const name of list) {
    if (typeof name !== 'string' || name.length > 200 || !NAME_RE.test(name)) throw bad();
    if (name.split('/').some(part => part === '.' || part === '..' || part.startsWith('-'))) throw bad();
  }
  return [...new Set(list)];
}

export function checkBring(list) {
  if (list === undefined || list === null) return [];
  const bad = new Error(`Nothing was copied: bring may only name ${BRING_NAMES.join(', ')}.`);
  if (!Array.isArray(list) || list.some(n => typeof n !== 'string' || !BRING_NAMES.includes(n))) throw bad;
  return [...new Set(list)];
}

// A path the walk found (a link out of the project, a file with a second name) as an exclude of exactly that path:
// anchored at the top with /, and every character rsync could read as a pattern or a control character made a ?,
// which matches any one character. So the pattern can only ever leave out more, never bring anything back.
export const exactPattern = rel => `/${rel.replace(/[*?[\]\\\x00-\x1f\x7f]/g, '?')}`;

// The --exclude arguments, in order: always, the build folders not brought, the caller's names, then the walk's.
export function excludeArgs({ bring = [], leaveOut = [], found = [] } = {}) {
  const always = [...new Set(ALWAYS.flatMap(p => [p, anyCase(p)]))];
  const build = Object.entries(BUILD_FOLDERS).filter(([key]) => !bring.includes(key)).map(([, p]) => p);
  return [...always, ...build, ...leaveOut.map(n => `/${n}/`), ...found.map(exactPattern)].map(p => `--exclude=${p}`);
}
