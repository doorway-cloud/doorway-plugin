// cli-plugin/plugin/lib/sync/walk.mjs
// The walk over the project before the engine's own copy (design rule 14, attack/safety.md finding 3): with lstat,
// never following a link, it finds every link whose target, resolved, is not inside the project (or leads nowhere)
// and every regular file with more than one hard link (a second name can make the SSH key look like an ordinary
// file). The copy leaves each of them out by its exact path. It does not go into a folder the copy leaves out anyway.
//
// It keeps its own list of folders still to read, so a deep tree can't overflow the stack, and it stops at LIMITS:
// then the copy does not start, and the owner is told to leave out a big folder.

import fs from 'node:fs';
import path from 'node:path';
import { alwaysLeftOut, alwaysLeftOutFolder, buildFolderLeftOut } from './leave-outs.mjs';

export const LIMITS = Object.freeze({ entries: 100000, found: 1000, ms: 20000 });

// p (a real path) is root or lies inside it.
function inside(root, p) {
  const rel = path.relative(root, p);
  return rel === '' || !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}

// root: the project's real path (projectFolder). bring, leaveOut: the checked arguments, so the walk skips exactly
// the folders the copy leaves out. Returns { found: [{ path, why }] } with paths below root joined by /.
// With collect, also entries: what the pack sends (pack.mjs), from the same pass and the same skip rules: every
// folder it goes into, every regular file with one name, and every link that stays inside, each with its lstat
// (a link with its target), parents before what they hold.
export function walkProject(root, { bring = [], leaveOut = [], limits = LIMITS, clock = Date.now, collect = false } = {}) {
  const started = clock();
  const found = [];
  const entries = collect ? [] : null;
  const keep = (rel, type, st, link) => { if (entries) entries.push({ path: rel, type, st, ...(link !== undefined ? { link } : {}) }); };
  const tooBig = () => new Error(`Nothing was copied: the project has more than ${limits.entries} files and folders outside the folders ` +
    'the copy leaves out, or Doorway could not look at them all in time. Leave out a big folder with leave_out, then call again.');
  const tooMany = () => new Error(`Nothing was copied: the project has more than ${limits.found} links out of it or files with a second name ` +
    '(a hard link). Leave out the folder that holds them with leave_out, then call again.');
  const add = (rel, why) => { if (found.push({ path: rel, why }) > limits.found) throw tooMany(); };
  let seen = 0;
  const todo = [''];
  while (todo.length) {
    const dir = todo.pop();
    let names;
    try { names = fs.readdirSync(path.join(root, dir)); }
    catch { throw new Error(`Nothing was copied: Doorway can't read the folder ${dir || '.'} in the project.`); }
    for (const name of names) {
      if (++seen > limits.entries || clock() - started > limits.ms) throw tooBig();
      const rel = dir ? `${dir}/${name}` : name;
      const full = path.join(root, rel);
      let st;
      try { st = fs.lstatSync(full); } catch { continue; }        // gone since the folder was read: rsync won't see it either
      if (alwaysLeftOut(name)) continue;                           // left out in any letter case, folder and all
      if (st.isSymbolicLink()) {
        if (buildFolderLeftOut(rel, false, bring)) continue;         // rsync's node_modules and the like match a link too
        let real = null;
        try { real = fs.realpathSync.native(full); } catch { /* leads nowhere, or round in a circle */ }
        if (!real || !inside(root, real)) add(rel, real ? 'a link out of the project' : 'a link that leads nowhere');
        else if (entries) {
          let link = null;
          try { link = fs.readlinkSync(full); } catch { /* gone since: rsync won't see it either */ }
          if (link !== null) keep(rel, 'link', st, link);
        }
      } else if (st.isDirectory()) {
        if (alwaysLeftOutFolder(name) || buildFolderLeftOut(rel, true, bring) || leaveOut.includes(rel)) continue;
        keep(rel, 'dir', st);
        todo.push(rel);
      } else if (st.isFile()) {
        if (buildFolderLeftOut(rel, false, bring)) continue;
        if (st.nlink > 1) add(rel, 'a file with a second name (a hard link)');
        else keep(rel, 'file', st);
      }
      // Anything else (a device, a socket, a pipe) rsync -rlt skips, and so does the pack.
    }
  }
  return entries ? { found, entries } : { found };
}

// The project's Procfile and deploy.sh, when one holds a carriage return: one line each for the owner. The files
// are not changed. A link or anything but a small regular file is not read.
export function lineEndingNotes(root) {
  const notes = [];
  for (const [name, line] of [
    ['Procfile', 'The Procfile has Windows line endings, and doorway-restart on the server refuses such a Procfile: save it with plain \\n line endings.'],
    ['deploy.sh', 'deploy.sh has Windows line endings, which break it on the server: save it with plain \\n line endings.'],
  ]) {
    try {
      const file = path.join(root, name);
      const st = fs.lstatSync(file);
      if (st.isFile() && st.size <= 1024 * 1024 && fs.readFileSync(file).includes(13)) notes.push(line);
    } catch { /* no such file */ }
  }
  return notes;
}
