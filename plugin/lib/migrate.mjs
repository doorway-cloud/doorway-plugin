// cli-plugin/plugin/lib/migrate.mjs
// This build's files in its own folder. Before 0.9.0 the only build kept hosts.json, ssh_config and known_hosts
// in MOVED_FROM; that folder belongs to another build now. A build with MOVED_FROM calls settleFiles when it starts
// and before every write, because a session still running an older version can write its files there again:
//
// - first time: the new folder is built whole under a temporary name beside it, renamed into place, and only
//   then are the old files removed. A start that finds a temporary folder from a run that stopped clears it
//   (after 10 minutes) and starts again.
// - after that: the apps in an old hosts.json are merged into this build's (an app only in the old file is
//   added; for an app in both, this build's entry stays) and the old files are removed.
//
// It touches only a hosts.json with no "environment" (or this build's): another build's, or one that can't be read,
// stays as it is. It never removes an old file that changed while it worked, and an app it can't read is kept in
// hosts.json.before-move. The keychain item is not part of it: its name doesn't change.

import fs from 'node:fs';
import path from 'node:path';
import { ENV, FILES_DIR, MOVED_FROM, SSH_CONFIG_SHOWN, oldAlias } from './constants.mjs';
import { hostEntryFromSaved, readHostsFile, writeHostFiles } from './sshconfig.mjs';

export const FILES = ['hosts.json', 'ssh_config', 'known_hosts'];
const STALE_MS = 10 * 60_000;
const RETRY = new Set(['EEXIST', 'ENOTEMPTY', 'ENOENT']);

const exists = f => { try { fs.lstatSync(f); return true; } catch { return false; } };
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// A rename onto dir failed because dir is already there: ENOTEMPTY or EEXIST (POSIX systems), or EPERM with
// the folder there (Windows).
export const alreadyThere = (e, dir) => e?.code === 'ENOTEMPTY' || e?.code === 'EEXIST' || (e?.code === 'EPERM' && exists(dir));

function clearStaleTemps(p, now) {
  const prefix = `${path.basename(p.doorway)}.moving-`;
  let names = [];
  try { names = fs.readdirSync(p.home).filter(n => n.startsWith(prefix)); } catch { return; }
  for (const n of names) {
    const f = path.join(p.home, n);
    try { if (now - fs.lstatSync(f).mtimeMs > STALE_MS) fs.rmSync(f, { recursive: true, force: true }); } catch { /* gone already */ }
  }
}

// Remove the old build's three files, unless its hosts.json changed since it was read (then the next run merges it).
function removeOld(oldDir, text) {
  const hostsFile = path.join(oldDir, 'hosts.json');
  try { if (fs.readFileSync(hostsFile, 'utf8') !== text) return; } catch { return; }
  for (const f of FILES) { try { fs.unlinkSync(path.join(oldDir, f)); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
  try { fs.rmdirSync(oldDir); } catch { /* not empty: something else is in it, leave it */ }
}

// Keep the old list beside the new one when some of its apps couldn't be read. Never overwrites a copy.
function keepCopy(dir, text, stamp) {
  for (const name of ['hosts.json.before-move', `hosts.json.before-move-${stamp}`]) {
    try { fs.writeFileSync(path.join(dir, name), text, { mode: 0o600, flag: 'wx' }); return name; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  return null;
}

function once(p, o) {
  const oldDir = path.join(p.home, o.from);
  if (path.resolve(oldDir) === path.resolve(p.doorway)) return null;
  clearStaleTemps(p, o.now());
  const old = readHostsFile(path.join(oldDir, 'hosts.json'));
  if (old.kind === 'none') return null;
  if (old.kind === 'bad') {
    return `~/${o.from}/hosts.json can't be read as Doorway's list of apps, so it was left where it is and nothing moved. ` +
      `If it is this plugin's, move it aside; the next deploy writes ~/${o.dir} from your apps.`;
  }
  if (old.environment !== null && old.environment !== o.env) return null;      // another build's files
  let cur = readHostsFile(p.hosts);
  if (cur.kind === 'bad') return `~/${o.dir}/hosts.json can't be read as Doorway's list of apps, so ~/${o.from} was left as it is.`;
  const fromOld = old.raw.map(hostEntryFromSaved).filter(Boolean);
  const dropped = old.raw.length - fromOld.length;
  const stamp = new Date(o.now()).toISOString().replace(/[-:]|\.\d+/g, '');
  const after = `ssh and rsync commands must now use -F ${o.shown}${o.alsoName ? ` (an app's ${o.alsoName} name still works with it)` : ''}.`;

  const movedLine = copy => `Moved this plugin's files from ~/${o.from} to ~/${o.dir}. ${after}` +
    (dropped ? ` ${plural(dropped, 'saved app')} that couldn't be read ${dropped === 1 ? 'was' : 'were'} left out; the old list is kept as ~/${o.dir}/${copy}.` : '');

  if (cur.kind === 'none' && !FILES.some(f => exists(path.join(p.doorway, f)))) {
    const tmp = `${p.doorway}.moving-${process.pid}-${o.now()}`;
    fs.mkdirSync(tmp, { mode: 0o700 });
    let copy = null, renamed = false;
    try {
      writeHostFiles(tmp, fromOld);
      if (dropped) copy = keepCopy(tmp, old.text, stamp);
      fs.renameSync(tmp, p.doorway);         // replaces only an empty folder
      renamed = true;
    } catch (e) {
      // ENOTEMPTY/EEXIST: the folder holds something else (a .DS_Store, or another server's move): merge below.
      // Windows refuses a rename onto any folder that is there, empty or not, and Node.js reports that as EPERM
      // (libuv maps ERROR_ACCESS_DENIED so); it is the same case when the folder is there, a real error when not.
      if (!alreadyThere(e, p.doorway)) throw e;
    } finally {
      if (!renamed) fs.rmSync(tmp, { recursive: true, force: true });
    }
    if (renamed) {
      removeOld(oldDir, old.text);
      return movedLine(copy);
    }
  }
  // Read this build's list again: another server may have moved the files between the first read and now.
  cur = readHostsFile(p.hosts);
  if (cur.kind === 'bad') return `~/${o.dir}/hosts.json can't be read as Doorway's list of apps, so ~/${o.from} was left as it is.`;

  // This build's folder is there: an older session wrote into the old one since (or the folder held a stray
  // file). Merge, then remove the old files. For an app in both, this build's entry stays: the old file can be
  // stale, and it would bring back an old address. An app found only in the old file is always kept.
  const first = cur.kind === 'none';
  const merged = new Map((cur.kind === 'ok' ? cur.raw.map(hostEntryFromSaved).filter(Boolean) : []).map(e => [e.subdomain, e]));
  let added = 0;
  for (const e of fromOld) if (!merged.has(e.subdomain)) { merged.set(e.subdomain, e); added += 1; }
  let copy = null;
  if (added || first) {
    fs.mkdirSync(p.doorway, { recursive: true, mode: 0o700 });
    fs.chmodSync(p.doorway, 0o700);
    writeHostFiles(p.doorway, [...merged.values()]);
  }
  if (dropped) copy = keepCopy(p.doorway, old.text, stamp);
  removeOld(oldDir, old.text);
  if (first) return movedLine(copy);
  if (!added && !dropped) return null;
  return `Took ${plural(added, 'app')} that an older Doorway session saved in ~/${o.from} into ~/${o.dir}, and removed its files there. ${after}` +
    (dropped ? ` ${plural(dropped, 'saved app')} that couldn't be read ${dropped === 1 ? 'is' : 'are'} kept in ~/${o.dir}/${copy}.` : '');
}

// Returns one line saying what it did, or null when there was nothing to do (or another process just did it).
export function settleFiles(p, { from = MOVED_FROM, env = ENV, dir = FILES_DIR, now = Date.now } = {}) {
  if (!from) return null;
  const o = { from, env, dir, now, shown: dir === FILES_DIR ? SSH_CONFIG_SHOWN : `~/${dir}/ssh_config`, alsoName: oldAlias('<subdomain>') };
  try {
    return once(p, o);
  } catch (e) {
    if (!RETRY.has(e.code)) throw e;
    return once(p, o);                       // another process moved or removed something meanwhile: look again
  }
}
