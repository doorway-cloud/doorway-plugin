// cli-plugin/plugin/hooks/rules/paths.mjs
// What counts as a secret file: dot-env files (but not their .example/.sample/.template copies) and the laptop's
// Doorway SSH private key, in any letter case. Used on file paths, search paths and globs, tool arguments and
// command text. SECRET_NAMES and isSecretName are the one list other layers reuse (a sync's leave-outs, the deny
// rules an owner is asked for), so that what the guard calls secret, every layer calls secret.

import path from 'node:path';
import { FILES_DIR, MOVED_FROM } from '../../lib/constants.mjs';

export const ALLOWED_ENV = /^\.env\.(example|sample|template)$/i;
export const ENV_NAME = /^(\.env(\..+)?|\.envrc|.+\.env)$/i;               // .env, .env.local, .envrc, prod.env
// A dot-env name as a token in command text or a glob. process.env, import.meta.env, Deno.env and Bun.env are code.
export const ENV_TOKEN = /(^|[\s'"=:<>|;&(){}\/])(\.env(?:\.[\w*?.-]+)?|\.env\*|\.envrc|(?!(?:process|import\.meta|Deno|Bun)\.env(?![\w.-]))[\w-][\w.-]*\.env|\*\.env)(?=$|[\s'"|;&)<>}:])/i;
const ENV_TOKENS = new RegExp(ENV_TOKEN.source, 'gi');
export const PRIVATE_KEY_NAME = 'doorway_ed25519';
export const PRIVATE_KEY = /doorway_ed25519(?!\.pub)/i;
// A Windows short (8.3) name of the key or of a dot-env file, as Windows makes them: DOORWA~1, ENV~1, ENVLOC~1.LOC.
const SHORT_NAME = /^(doorwa|env\w{0,3})~\d+(\.(?!pub$)\w{0,3})?$/i;

// The one list. Names compare in any letter case: the Mac's and Windows' disks ignore it.
export const SECRET_NAMES = Object.freeze({
  env: Object.freeze(['.env', '.env.*', '*.env', '.envrc']),               // dot-env files
  allowed: Object.freeze(['.env.example', '.env.sample', '.env.template']),  // copies without values, never secret
  key: Object.freeze([PRIVATE_KEY_NAME]),                                    // the laptop's Doorway SSH private key
  folders: Object.freeze(['.ssh', FILES_DIR, ...(MOVED_FROM ? [MOVED_FROM] : [])]),  // where the key and the sign-in live
  signIn: Object.freeze(['credential*']),                                    // the sign-in file (Linux), inside a files folder
});

export const FILE_REASON = 'This file can hold provider keys or the SSH private key, so Claude may not open or change it.';
export const NOTEBOOK_REASON = 'This file can hold secrets.';
export const SEARCH_REASON = 'This search reads .env files.';
export const SEARCH_FOLDER_REASON = 'This search reads the SSH folder or Doorway\'s own files folder, where the private key and the sign-in are kept.';
export const TOOL_REASON = 'This tool call names a .env file or the SSH private key.';
export const COMMAND_ENV_REASON = 'This command touches a .env file, which can hold provider keys.';
export const COMMAND_KEY_REASON = 'This command touches the laptop\'s Doorway SSH private key.';
export const GLOB_FOLDER_REASON = 'This command uses a wildcard in the SSH folder or Doorway\'s own files folder, where the private key and the sign-in are kept.';

// A path as Windows reads it: \ is /, the \\?\ and \\.\ prefixes and a trailing ::$DATA mean nothing, and a
// trailing dot or space of each part is dropped (C:\app\.env. is C:\app\.env).
export function normalisePath(p) {
  const s = String(p).replace(/\\/g, '/').replace(/^\/\/[?.]\//, '').replace(/::\$DATA(?=\/|$)/gi, '');
  return s.split('/').map(part => (part === '.' || part === '..' ? part : part.replace(/[. ]+$/, ''))).join('/');
}

// One file name (no folder) that is secret.
export function isSecretName(name) {
  if (typeof name !== 'string' || !name) return false;
  const base = name.toLowerCase();
  if (base === PRIVATE_KEY_NAME || SHORT_NAME.test(base)) return true;
  return ENV_NAME.test(base) && !ALLOWED_ENV.test(base);
}

export function isSecretPath(p) {
  if (typeof p !== 'string' || !p) return false;
  return isSecretName(path.posix.basename(normalisePath(p)));
}

// A folder name that holds the key or the sign-in: .ssh, this build's files folder, any other .doorway… folder.
export const isSecretFolderName = name => /^\.ssh$|^\.doorway([-.][\w.-]*)?$/i.test(name) || SECRET_NAMES.folders.some(f => f.toLowerCase() === name.toLowerCase());
export const inSecretFolder = p => typeof p === 'string' && normalisePath(p).split('/').some(isSecretFolderName);

// Text (a command with its sync excludes already taken out) that names a dot-env file other than an allowed copy.
export function namesEnvFile(text) {
  return ENV_TOKEN.test(text) && ![...text.matchAll(ENV_TOKENS)].every(m => ALLOWED_ENV.test(m[2]));
}

export const namesPrivateKey = text => PRIVATE_KEY.test(text);

// A search's path or glob that is, or names, a dot-env file (an allowed copy counts here too).
export const searchesSecret = v => isSecretPath(v) || (typeof v === 'string' && ENV_TOKEN.test(' ' + v));

// One argument of another tool's call that looks like a path (no space, a slash or a leading dot) to a secret file.
export const argumentIsSecretPath = s => !/\s/.test(s) && /[/\\]|^\./.test(s) && isSecretPath(s);

// One white-space-separated word of another tool's text, read as a path: punctuation around it and %-escapes
// (file:///x/.e%6Ev) don't hide the name. process.env, import.meta.env, Deno.env and Bun.env are code.
const CODE_ENV = /\b(process|import\.meta|deno|bun)\.env$/i;
export function wordIsSecretPath(word) {
  let w = word.replace(/^[("'<[{`]+|[)"'>\]},;:!?`]+$/g, '');
  if (/%[0-9a-f]{2}/i.test(w)) { try { w = decodeURIComponent(w); } catch { /* not an escape; keep the word */ } }
  return isSecretPath(w) && !CODE_ENV.test(w);
}

// ---- Wildcards. A pattern (a shell word with * ? [ ] or { }, a search's glob) could match a secret name when it
// matches one of these sample names with at least one of its own letters on the name's secret part (the .env,
// .envrc or key letters), or starts with .env. as a literal. So .e?v, *.{env,txt}, *25519 and .e*.local count,
// while *test* (which matches .env.test only through "test") and *.json don't. Samples rather than every possible
// name: test_* could match test_x.env, but treating every pattern that ends in * as secret would block ordinary work.
const sample = (name, from, to) => ({ name, from, to });
const ENV_SAMPLES = [
  sample('.env', 0, 4), sample('.envrc', 0, 6),
  ...['local', 'development', 'production', 'test', 'dev', 'prod', 'q'].map(s => sample(`.env.${s}`, 0, 4)),
  ...['q', 'app', 'prod', 'dev', 'local', 'config', 'secrets'].map(s => sample(`${s}.env`, s.length, s.length + 4)),
];
const KEY_SAMPLES = [sample(PRIVATE_KEY_NAME, 0, PRIVATE_KEY_NAME.length)];
const BRACE_LIMIT = 256;

// Brace expansion as the shell does it ({a,b}, {a..e}, {1..9}), at most BRACE_LIMIT words and BRACE_CHARS
// characters in all; null if more.
const BRACE_CHARS = 65536;
export function expandBraces(word) {
  const out = [];
  let chars = 0;
  const walk = w => {
    if ((chars += w.length) > BRACE_CHARS) return false;
    let depth = 0, start = -1;
    for (let i = 0; i < w.length; i++) {
      const c = w[i];
      if (c === '\\') { i++; continue; }
      if (c === '{') { if (depth++ === 0) start = i; continue; }
      if (c !== '}' || depth === 0 || --depth > 0) continue;
      const inner = w.slice(start + 1, i), options = braceOptions(inner);
      if (!options) continue;                                   // {} or {x}: plain characters
      for (const o of options) { if (!walk(w.slice(0, start) + o + w.slice(i + 1))) return false; }
      return true;
    }
    out.push(w);
    return out.length <= BRACE_LIMIT;
  };
  return walk(word) ? out : null;
}

function braceOptions(inner) {
  const parts = [];
  let depth = 0, from = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0) { parts.push(inner.slice(from, i)); from = i + 1; }
  }
  if (parts.length) return [...parts, inner.slice(from)];
  const range = /^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])$/.exec(inner);
  if (!range) return null;
  const num = /\d/.test(range[1]);
  const [a, b] = num ? [Number(range[1]), Number(range[2])] : [range[1].charCodeAt(0), range[2].charCodeAt(0)];
  if (Number.isNaN(a) || Number.isNaN(b) || Math.abs(a - b) >= BRACE_LIMIT) return Array.from({ length: BRACE_LIMIT + 1 }, () => '');
  const step = a <= b ? 1 : -1, list = [];
  for (let v = a; v !== b + step; v += step) list.push(num ? String(v) : String.fromCharCode(v));
  return list;
}

// A pattern without braces as a list of tokens: { lit }, { any } (?), { star } (*), { set, not } ([...]).
function tokens(p) {
  const t = [], lastClose = p.lastIndexOf(']');        // past it no [ closes, so a run of [[[ stays linear
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '\\') { if (i + 1 < p.length) t.push({ lit: p[++i].toLowerCase() }); continue; }
    if (c === '*') { if (!t.at(-1)?.star) t.push({ star: true }); continue; }
    if (c === '?') { t.push({ any: true }); continue; }
    if (c === '[' && i < lastClose) {
      let j = i + 1;
      const not = p[j] === '!' || p[j] === '^';
      if (not) j++;
      if (p[j] === ']') j++;
      const end = p.indexOf(']', j);
      if (end > 0) { t.push({ set: p.slice(not ? i + 2 : i + 1, end), not }); i = end; continue; }
    }
    t.push({ lit: c.toLowerCase() });
  }
  return t;
}

function inSet(set, c) {
  for (let i = 0; i < set.length; i++) {
    if (set[i + 1] === '-' && i + 2 < set.length) { if (c >= set[i].toLowerCase() && c <= set[i + 2].toLowerCase()) return true; i += 2; continue; }
    if (set[i].toLowerCase() === c) return true;
  }
  return false;
}

const matchChar = (t, c) => (t.any ? true : t.set !== undefined ? inSet(t.set, c) !== t.not : t.lit === c);

// Whether the tokens match the whole sample, case ignored, with a letter of the pattern (not a ? or *) on the
// sample's secret part [from, to). One pass per token over the sample's positions; each position holds
// 0 (not reached), 1 (reached) or 2 (reached with a letter on the secret part). Only a letter or digit counts, or
// a "." that is the pattern's first character (a pattern aimed at dot-files): a dot in the middle (*.*, *_*)
// matches nothing that * alone does not, and * alone is allowed.
function matches(toks, { name, from = 0, to = name.length }) {
  const s = name.toLowerCase(), n = s.length;
  let cur = new Array(n + 1).fill(0);
  cur[0] = 1;
  for (const [k, t] of toks.entries()) {
    const next = new Array(n + 1).fill(0);
    let live = false;
    if (t.star) { let best = 0; for (let j = 0; j <= n; j++) { best = Math.max(best, cur[j]); next[j] = best; live = live || best > 0; } }
    else {
      for (let j = 1; j <= n; j++) {
        if (!cur[j - 1] || !matchChar(t, s[j - 1])) continue;
        const c = s[j - 1], counts = !t.any && (/[a-z0-9]/.test(c) || (c === '.' && k === 0));
        next[j] = counts && j - 1 >= from && j - 1 < to ? 2 : cur[j - 1];
        live = true;
      }
    }
    if (!live) return false;
    cur = next;
  }
  return cur[n] === 2;
}

const hasLiteral = toks => toks.some(t => t.lit !== undefined || t.set !== undefined);
const hasWildcard = toks => toks.some(t => t.lit === undefined);

// What one pattern (a file name, no folder) could match: 'env', 'key', or null. A pattern of wildcards alone
// (*, **, ?*) matches anything and stays allowed, as `src/**` and `ls *` must; a name with no wildcard is left to
// the name rules. Too many brace alternatives count as a match.
export function patternMatches(pattern, { samples = null } = {}) {
  const words = expandBraces(pattern);
  if (!words) return 'env';
  for (const w of words) {
    const toks = tokens(w);
    if (!hasWildcard(toks)) {                                 // a word a brace made: .{e,x}nv is .env and .xnv
      const plain = toks.map(t => t.lit).join('');
      if (!samples && words.length > 1 && isSecretName(plain)) return plain.toLowerCase() === PRIVATE_KEY_NAME ? 'key' : 'env';
      continue;
    }
    if (!hasLiteral(toks)) continue;
    if (samples) { if (samples.some(s => matches(toks, sample(s, 0, s.length)))) return 'match'; continue; }
    if (KEY_SAMPLES.some(s => matches(toks, s))) return 'key';
    const lead = toks.findIndex(t => t.lit === undefined);
    if (ENV_SAMPLES.some(s => matches(toks, s)) || toks.slice(0, lead).map(t => t.lit).join('').startsWith('.env.')) return 'env';
  }
  return null;
}

// A folder part of a pattern: 'ssh' (.ssh, or a pattern that could be it), 'files' (a .doorway… folder), or null.
function folderKind(f) {
  const plain = f.replace(/\\(.)/g, '$1');
  if (/^\.ssh$/i.test(plain)) return 'ssh';
  if (isSecretFolderName(plain)) return 'files';
  if (patternMatches(f, { samples: ['.doorway', FILES_DIR] })) return 'files';
  return patternMatches(f, { samples: ['.ssh'] }) ? 'ssh' : null;
}

// A pattern whose folder part is, or could be, the SSH folder or a files folder: in a files folder any wildcard
// counts (every file there is Doorway's own); in the SSH folder a wildcard that could match the key, or one of
// wildcards alone (~/.ssh/*), counts, while ~/.ssh/*.pub and ~/.ssh/id_* stay allowed.
export function patternFolderProblem(pattern) {
  const parts = pattern.replace(/\/+$/, '').split('/');
  const last = parts.pop();
  const kinds = new Set(parts.filter(Boolean).map(folderKind));
  if (!kinds.has('ssh') && !kinds.has('files')) return null;
  for (const w of expandBraces(last) || [last]) {
    const toks = tokens(w);
    if (!hasWildcard(toks)) continue;                         // a plain name is left to the name rules
    if (kinds.has('files') || !hasLiteral(toks) || KEY_SAMPLES.some(s => matches(toks, s))) return GLOB_FOLDER_REASON;
  }
  return null;
}

// A pattern (with folders) that could match a secret file: a reason, or null.
export function patternProblem(pattern) {
  if (typeof pattern !== 'string' || !/[*?[{]/.test(pattern)) return null;
  const folder = patternFolderProblem(pattern);
  if (folder) return folder;
  const base = pattern.replace(/\/+$/, '').split('/').pop();
  const kind = patternMatches(base);
  return kind === 'key' ? COMMAND_KEY_REASON : kind ? COMMAND_ENV_REASON : null;
}

// A search (the Grep tool) over a secret folder, or with a glob that could match a secret file.
export function searchProblem(searchPath, glob) {
  if (inSecretFolder(searchPath)) return SEARCH_FOLDER_REASON;
  if (typeof glob === 'string' && /[*?[{]/.test(glob)) {
    const g = glob.replace(/^!/, '');
    if (patternFolderProblem(g)) return SEARCH_FOLDER_REASON;
    if (patternMatches(g.replace(/\/+$/, '').split('/').pop())) return SEARCH_REASON;
  }
  if (typeof glob === 'string' && isSignInPath(glob.replace(/^!/, ''))) return SEARCH_FOLDER_REASON;   // **/.doorway/credential
  return null;
}

// ---- The sign-in file. Where a system has no keychain (Linux), Doorway keeps its sign-in as `credential` in its
// files folder (~/.doorway/credential), and a save writes `credential.<random>.tmp` beside it first. The rule holds
// on every system: the guard can't tell where a command will run, and costs a Mac nothing. "The sign-in file" is
// credential… directly inside a Doorway files folder: this build's, the one an older build used (MOVED_FROM), or
// any other .doorway… folder, by any spelling the rules above read (~, $HOME, the full path, letter case, \ for /,
// . and .. parts, a wildcard that could match the name or the folder). The folder itself is a secret only as the
// target of a command that reads whole folders (store-linux.mjs); hosts.json, ssh_config and known_hosts in it
// stay readable by name, as the deploy's `ssh -F ~/<files folder>/ssh_config` needs.
export const SIGNIN_FILE_REASON = 'This file is where Doorway keeps its sign-in, so Claude may not open or change it.';
export const SIGNIN_TOOL_REASON = 'This tool call names the file where Doorway keeps its sign-in.';
export const SIGNIN_COMMAND_REASON = 'This command reads the file where Doorway keeps its sign-in.';
const SIGNIN_SAMPLES = ['credential', 'credential.0123456789abcdef.tmp'];
const FILES_FOLDER_SAMPLES = ['.doorway', FILES_DIR, ...(MOVED_FROM ? [MOVED_FROM] : [])];
const hasGlob = s => /[*?[{]/.test(s);
const unescape = s => s.replace(/\\(.)/g, '$1');

// A folder name, or a pattern that could be one, of a Doorway files folder (never .ssh). A pattern of wildcards
// alone (*, **) does not count: the shell's * skips dot-folders, and src/**/credentials.ts is ordinary work.
export function isFilesFolderPart(part) {
  if (typeof part !== 'string' || !part) return false;
  const plain = unescape(part);
  if (/^\.doorway([-.][\w.-]*)?$/i.test(plain) || FILES_FOLDER_SAMPLES.some(f => f.toLowerCase() === plain.toLowerCase())) return true;
  return hasGlob(part) && Boolean(patternMatches(part, { samples: FILES_FOLDER_SAMPLES }));
}

// A last part that is credential… (any letter case), or a pattern or brace list that could match the file's names.
export function isSignInPart(part) {
  if (typeof part !== 'string' || !part) return false;
  for (const w of expandBraces(part) || [part]) {
    if (unescape(w).toLowerCase().startsWith('credential')) return true;
    if (hasGlob(w) && patternMatches(w, { samples: SIGNIN_SAMPLES })) return true;
  }
  return false;
}

// A path as the rules above read it, with . and .. parts resolved, as its parts.
const pathParts = p => path.posix.normalize(normalisePath(p)).replace(/\/+$/, '').split('/');

// A path (or pattern) to the sign-in file: its last part names it and the part before is a files folder.
export function isSignInPath(p) {
  if (typeof p !== 'string' || !p || p.length > 4096) return false;
  const parts = pathParts(p);
  return parts.length >= 2 && isSignInPart(parts.at(-1)) && isFilesFolderPart(parts.at(-2));
}

// A path that is a files folder itself (~/.doorway, ~/.doorway/, ~/.doorway/.).
export function isFilesFolderPath(p) {
  if (typeof p !== 'string' || !p || p.length > 4096) return false;
  const last = pathParts(p).at(-1);
  return last !== '.' && last !== '..' && isFilesFolderPart(last);
}

// One word of another tool's text read as a path to the sign-in file, punctuation and %-escapes as wordIsSecretPath.
export function wordIsSignInPath(word) {
  let w = String(word).replace(/^[("'<[{`]+|[)"'>\]},;:!?`]+$/g, '');
  if (/%[0-9a-f]{2}/i.test(w)) { try { w = decodeURIComponent(w); } catch { /* not an escape; keep the word */ } }
  return isSignInPath(w);
}

// One argument of another tool's call that is one path (no space) to the sign-in file.
export const argumentIsSignInPath = s => typeof s === 'string' && !/\s/.test(s) && isSignInPath(s);
