// cli-plugin/plugin/lib/inspect-search.mjs
// The issuer search that doorway_inspect gives the AI as a command (SEARCH_REST in inspect.mjs: find ... -prune ... -exec
// grep -lI ...), done by the engine itself where the system has no POSIX find (the layer says: PLATFORM.hasFind is
// false on Windows). It looks at the same files the command looks at and answers the same question: which files below the
// project hold one of the three words that name an identity helper or an issuer.
//
// The same files as the command: source files by their ending (.js .mjs .cjs .ts .tsx .jsx .py), regular files only (a
// link is never followed or read), none in a folder the command prunes (node_modules, venv, __pycache__, dist, build and
// every name that starts with a dot), and none the copy always leaves out (dot-env files, the SSH key, .git; leave-outs.mjs).
// Besides what the command does: at most 1 MB of a file, text only (a file with a zero byte is binary and is skipped, as
// grep -I skips it), and the copy's walk limits for entries and time (sync/walk.mjs). When a limit stops the search it says
// so, and the list may be missing files.
//
// The answer holds paths below the project, with / between folders, never a line of content, at most MAX_SHOWN of them in
// the order of their names, and how many more there are.

import fs from 'node:fs';
import path from 'node:path';
import { alwaysLeftOut } from './sync/leave-outs.mjs';
import { LIMITS } from './sync/walk.mjs';

export const SEARCH_WORDS = Object.freeze(['DOORWAY_ISSUER', 'doorway-identity', 'doorway_identity']);
export const SEARCH_EXT = Object.freeze(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py']);
const PRUNED = new Set(['node_modules', 'venv', '__pycache__', 'dist', 'build']);
export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_SHOWN = 50;

// A name the command prunes: those five, and any name of a dot and at least one more character (find's '.?*').
export const prunedName = name => PRUNED.has(name) || (name.length >= 2 && name.startsWith('.'));

const WORDS = SEARCH_WORDS.map(w => Buffer.from(w, 'utf8'));

// Whether a file holds one of the words: a regular file of at most MAX_FILE_BYTES, no zero byte in it. false when it
// can't be read.
function holdsWord(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return false;
    const buf = Buffer.alloc(st.size);
    let n = 0, got;
    while (n < buf.length && (got = fs.readSync(fd, buf, n, buf.length - n, n)) > 0) n += got;
    const text = buf.subarray(0, n);
    if (text.includes(0)) return false;                 // binary: grep -I skips it too
    return WORDS.some(w => text.includes(w));
  } catch { return false; } finally { if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } } }
}

// { files (at most MAX_SHOWN paths), more (how many beyond those), complete (false when a limit stopped the search or a
// folder could not be read) }. root: the project folder. limits and clock: only tests change them.
export function searchIssuerFiles(root, { limits = LIMITS, clock = Date.now } = {}) {
  const started = clock();
  const found = [];
  let seen = 0, complete = true;
  const todo = [''];
  while (todo.length) {
    const dir = todo.pop();
    let entries;
    try { entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { if (dir) complete = false; continue; }
    for (const e of entries) {
      if (++seen > limits.entries || clock() - started > limits.ms) return finish(found, false);
      const name = e.name;
      if (prunedName(name) || alwaysLeftOut(name)) continue;
      const rel = dir ? `${dir}/${name}` : name;
      let st;
      try { st = fs.lstatSync(path.join(root, rel)); } catch { continue; }
      if (st.isSymbolicLink()) continue;               // find -type f is not a link, and a link is never followed
      if (st.isDirectory()) todo.push(rel);
      else if (st.isFile() && SEARCH_EXT.includes(path.extname(name)) && holdsWord(path.join(root, rel))) found.push(rel);
    }
  }
  return finish(found, complete);
}

function finish(found, complete) {
  const sorted = [...found].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { files: sorted.slice(0, MAX_SHOWN), more: Math.max(0, sorted.length - MAX_SHOWN), complete };
}
