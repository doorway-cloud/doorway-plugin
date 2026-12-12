// cli-plugin/plugin/lib/filestore.mjs
// The sign-in kept in a private file, for a system without a keychain: `credential` in this build's files folder
// (~/.doorway/credential in production), with the same three calls as keychain(): save, load and remove.
//
// The folder is a real folder of this user's with mode 0700, and the file a regular file of this user's that no
// one else may read or write, at most MAX_BYTES. A save writes a new temporary file (created, never opened when it
// already exists, mode 0600), flushes it to disk and renames it over the old one, so a reader sees the old sign-in
// or the new one, never half of one. Anything else on disk is one sentence that names the file and says to sign in
// again. No value from the file ever goes into an error, a log line or a process argument.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FILE_NAME = 'credential';
export const MAX_BYTES = 16384;
const TEMP_KEPT_MS = 60_000;                   // a save takes well under a second; older temporaries were left behind
export const isTempName = name => /^credential\.[0-9a-f]{16}\.tmp$/.test(name);

const C = fs.constants;
const myUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

// The folder as the owner knows it: ~/… when it is in the home folder.
function shown(p) {
  const home = os.homedir();
  return p.startsWith(home + path.sep) ? `~/${p.slice(home.length + 1)}` : p;
}

// A folder on a Windows disk as WSL mounts it (/mnt/c, /mnt/d/…), by its real path.
export const onWindowsDisk = p => typeof p === 'string' && /^\/mnt\/[A-Za-z]\//.test(`${p}/`);
export const WINDOWS_DISK_WHY = 'it is on a Windows disk, where files can\'t be made private';

// uid: whose files these must be (this process's user; a test passes another to see a file of someone else's).
// linuxDisk (WSL's store sets it; plain Linux's does not): the folder must be on the Linux disk, by its real path,
// and on a disk that keeps file modes: after the folder's chmod 0700 and the new file's chmod 0600 neither may still
// let others in, else nothing is written. realpath and modeOf (a descriptor's mode) are injectable for tests.
export function fileStore({ dir, now = Date.now, uid = myUid(), linuxDisk = null } = {}) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('The sign-in store needs an absolute folder.');
  const file = path.join(dir, FILE_NAME);
  const folderLine = why => new Error(`Doorway won't keep its sign-in in ${shown(dir)} because ${why}; move it aside and sign in again.`);
  const fileLine = why => new Error(`Doorway won't use its sign-in file ${shown(file)} because ${why}; remove it and sign in again.`);
  const diskLine = () => new Error(`Doorway won't keep its sign-in in ${shown(dir)} because ${WINDOWS_DISK_WHY}; use a home folder on the Linux disk.`);
  const disk = linuxDisk ? { realpath: fs.realpathSync, modeOf: fd => fs.fstatSync(fd).mode, ...linuxDisk } : null;
  // Whether the file system under fd kept a private mode (WSL only).
  const modesKept = fd => !disk || (disk.modeOf(fd) & 0o077) === 0;

  // The folder, or the folder it would be made in, on a Windows disk by its real path (WSL only).
  function onWindows() {
    for (const p of [dir, path.dirname(dir)]) {
      try { return onWindowsDisk(disk.realpath(p)) || onWindowsDisk(dir); } catch { /* not there yet: its parent */ }
    }
    return onWindowsDisk(dir);
  }

  // The folder checked through one open that follows no link, and its mode set to 0700 when it is ours and others
  // may read it. false when it is missing and create is false.
  function folder(create) {
    if (disk && onWindows()) throw diskLine();         // before mkdir: nothing is made on a Windows disk
    // A file or a link in its place makes mkdir fail; the open below says which.
    if (create) { try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { /* told below */ } }
    let fd;
    try { fd = fs.openSync(dir, C.O_RDONLY | (C.O_DIRECTORY ?? 0) | (C.O_NOFOLLOW ?? 0)); } catch (e) {
      if (e.code === 'ENOENT') { if (!create) return false; throw folderLine('it can\'t be made'); }
      // A link is ELOOP on Linux and ENOTDIR on macOS (O_DIRECTORY is checked first there): lstat says which.
      if (e.code === 'ELOOP' || e.code === 'ENOTDIR') {
        let link = false;
        try { link = fs.lstatSync(dir).isSymbolicLink(); } catch { /* gone: not a link */ }
        throw folderLine(link ? 'it is a link' : 'it is not a folder');
      }
      throw folderLine('it can\'t be opened');
    }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isDirectory()) throw folderLine('it is not a folder');
      if (uid !== null && st.uid !== uid) throw folderLine('another user owns it');
      if (st.mode & 0o077) fs.fchmodSync(fd, 0o700);
      if (!modesKept(fd)) throw diskLine();
    } finally { fs.closeSync(fd); }
    return true;
  }

  // Temporaries a stopped save left behind: plain files only, older than TEMP_KEPT_MS unless all is set.
  function clearTemps(all = false) {
    let names = [];
    try { names = fs.readdirSync(dir).filter(isTempName); } catch { return; }
    for (const n of names) {
      const f = path.join(dir, n);
      try {
        const st = fs.lstatSync(f);
        if (st.isFile() && (all || now() - st.mtimeMs > TEMP_KEPT_MS)) fs.unlinkSync(f);
      } catch { /* gone already */ }
    }
  }

  // Why the file can't be used, or null: a regular file of this user's, private, small enough.
  function problem(st) {
    if (st.isSymbolicLink()) return 'it is a link';
    if (!st.isFile()) return 'it is not a plain file';
    if (uid !== null && st.uid !== uid) return 'another user owns it';
    if (st.mode & 0o077) return 'other users can read or change it';
    if (st.size > MAX_BYTES) return 'it is larger than a sign-in';
    return null;
  }

  return {
    async save(credential) {
      const text = JSON.stringify(credential);
      if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES) throw new Error('The sign-in is too large for its file.');
      folder(true);
      clearTemps();
      const tmp = path.join(dir, `${FILE_NAME}.${crypto.randomBytes(8).toString('hex')}.tmp`);
      let fd = null;
      try {
        fd = fs.openSync(tmp, C.O_WRONLY | C.O_CREAT | C.O_EXCL | (C.O_NOFOLLOW ?? 0), 0o600);
        fs.fchmodSync(fd, 0o600);
        // Checked before a byte of the sign-in is written.
        if (!modesKept(fd)) throw Object.assign(diskLine(), { told: true });
        fs.writeSync(fd, text);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
        fs.renameSync(tmp, file);
      } catch (e) {
        if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } }
        try { fs.unlinkSync(tmp); } catch { /* not made, or renamed */ }
        if (e?.told) throw e;
        throw new Error(`Doorway couldn't save its sign-in in ${shown(dir)} (${e.code || 'error'}).`);
      }
      // The rename itself reaches the disk with the folder's own flush; a system that can't flush a folder still renamed.
      try { const d = fs.openSync(dir, C.O_RDONLY); try { fs.fsyncSync(d); } finally { fs.closeSync(d); } } catch { /* best effort */ }
    },

    async load() {
      if (!folder(false)) return null;
      clearTemps();
      let st;
      try { st = fs.lstatSync(file); } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw fileLine('it can\'t be read');
      }
      const why = problem(st);
      if (why) throw fileLine(why);
      let fd, text;
      // O_NONBLOCK: a pipe put in its place since the look above must not hang the open.
      try { fd = fs.openSync(file, C.O_RDONLY | (C.O_NOFOLLOW ?? 0) | (C.O_NONBLOCK ?? 0)); } catch (e) {
        if (e.code === 'ENOENT') return null;          // removed since the look above
        throw fileLine(e.code === 'ELOOP' ? 'it is a link' : 'it can\'t be read');
      }
      try {
        // The file that was opened is checked again: a save may have renamed a new one into place since the look
        // above, which is fine, as long as what was opened is still a private, small, regular file of this user's.
        const again = problem(fs.fstatSync(fd));
        if (again) throw fileLine(again);
        const buf = Buffer.alloc(MAX_BYTES + 1);
        let n = 0, got;
        while (n < buf.length && (got = fs.readSync(fd, buf, n, buf.length - n, n)) > 0) n += got;
        if (n > MAX_BYTES) throw fileLine('it is larger than a sign-in');
        text = buf.subarray(0, n).toString('utf8');
      } finally { fs.closeSync(fd); }
      let value;
      try { value = JSON.parse(text); } catch { return null; }
      return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
    },

    async remove() {
      if (!folder(false)) return;
      try { fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw new Error(`Doorway couldn't remove its sign-in file ${shown(file)} (${e.code || 'error'}).`); }
      clearTemps(true);
    },
  };
}
