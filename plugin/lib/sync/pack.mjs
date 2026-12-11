// cli-plugin/plugin/lib/sync/pack.mjs
// The pack (piece S1b): the engine's copy for a system without a trusted rsync. It packs exactly what the rsync way
// sends (the walk's entries, after every leave-out, no links out and no hard-linked files) into one gzip-compressed
// tar stream in POSIX pax format (ustar headers, and a pax extended header where a name or a link is not short plain
// ASCII), which GNU tar on the server reads. No dependency: the headers are written here, zlib compresses.
//
// The pack holds two small lists outside the project tree (LIST_NAMES: the caller's folders and the walk's exact
// paths to leave alone on the server, one plain name a line) and the project under PROJECT/. Links come last, so
// that nothing in the pack is ever written through a link the pack made (the server's script checks this order).
// Each entry carries its own modification time in whole seconds, so a copy with no change sets nothing aside.
// The pack is written to a file in the run's private folder while its checksum is computed: the script on the
// server is given the checksum before the first byte arrives, and nothing is held in memory.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { checkLeaveOut } from './leave-outs.mjs';

export const PROJECT = 'project';
export const LIST_NAMES = Object.freeze({ folders: 'doorway-leave-out-folders', paths: 'doorway-leave-out-paths' });
export const PACK_TRIES = 3;                     // the first try and at most two more when a file changes meanwhile

const BLOCK = 512;
const RECORD = 20 * BLOCK;                       // tar's usual record; the end is padded to it
const READ = 64 * 1024;
const OCTAL_MAX = 8 ** 11 - 1;                   // the largest size or time a 12-byte octal field holds
const NO_FOLLOW = fs.constants.O_NOFOLLOW || 0;  // not on every system; the fstat check below holds everywhere

// A file that changed while it was packed: the pack starts again from the beginning.
class Changed extends Error {}

// A name the caller's leave_out rule accepts (leave-outs.mjs), the only kind of line the lists may hold.
const plain = name => { try { checkLeaveOut([name]); return true; } catch { return false; } };

// The two lists: the caller's folders (already checked), and the walk's paths (links out, hard-linked files) that
// are plain names. A path that is not plain can't be named in the list, so the server's rsync does not keep an
// earlier copy of it: that copy goes to the trash like any removed file. Returns { folders, paths, notListed }.
export function leaveOutLists({ leaveOut = [], found = [] } = {}) {
  const folders = checkLeaveOut(leaveOut);
  const paths = [], notListed = [];
  for (const f of found) (plain(f) ? paths : notListed).push(f);
  return { folders, paths, notListed };
}

// A file or folder name the pack refuses: one with a line break or a NUL (the server lists the pack line by line).
// The sentence names only the folder it is in.
function checkName(rel) {
  if (!/[\n\r\0]/.test(rel)) return;
  const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  const shown = dir.replace(/[\x00-\x1f\x7f-\x9f]/g, '?').slice(0, 200);
  throw new Error(`Nothing was copied: a file in ${dir ? `the folder ${shown}` : 'the top folder'} of the project has a line break in its name; rename it, or leave out that folder with leave_out.`);
}

const ascii = s => /^[\x20-\x7e]*$/.test(s);

function octal(buf, off, len, n) {
  buf.write(`${Math.trunc(n).toString(8).padStart(len - 1, '0')}\0`, off, len, 'latin1');
}

// One ustar header. name and linkname are ASCII here (the pax header carries the real ones).
function ustar({ name, mode, size = 0, mtime, type, linkname = '' }) {
  const b = Buffer.alloc(BLOCK);
  b.write(name, 0, 100, 'latin1');
  octal(b, 100, 8, mode);
  octal(b, 108, 8, 0);                           // owner and group 0, names empty: the server unpacks as dev
  octal(b, 116, 8, 0);
  octal(b, 124, 12, Math.min(size, OCTAL_MAX));
  octal(b, 136, 12, mtime);
  b.fill(0x20, 148, 156);
  b.write(type, 156, 1, 'latin1');
  b.write(linkname, 157, 100, 'latin1');
  b.write('ustar\0', 257, 6, 'latin1');
  b.write('00', 263, 2, 'latin1');
  let sum = 0;
  for (const c of b) sum += c;
  b.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1');
  return b;
}

// One pax record, "<length> <key>=<value>\n", the length counting itself.
function record(key, value) {
  const body = Buffer.byteLength(` ${key}=${value}\n`);
  const digits = String(body).length;
  let len = body + digits;
  if (String(len).length > digits) len += 1;     // writing the length made it one digit longer
  return `${len} ${key}=${value}\n`;
}

const pad = n => Buffer.alloc((BLOCK - (n % BLOCK)) % BLOCK);

// The headers of one entry: a pax header first when the name or link is long or not plain ASCII, or the size too
// large for ustar. The ustar header then holds a short ASCII stand-in name.
function headers({ name, mode, size = 0, mtime, type, linkname = '' }) {
  const recs = [];
  const fits = s => ascii(s) && Buffer.byteLength(s) <= 100;
  if (!fits(name)) recs.push(record('path', name));
  if (linkname && !fits(linkname)) recs.push(record('linkpath', linkname));
  if (size > OCTAL_MAX) recs.push(record('size', String(size)));
  const short = s => s.replace(/[^\x20-\x7e]/g, '_').slice(0, 100);
  const main = ustar({ name: fits(name) ? name : short(name), mode, size, mtime, type, linkname: fits(linkname) ? linkname : short(linkname) });
  if (!recs.length) return [main];
  const text = Buffer.from(recs.join(''), 'utf8');
  return [ustar({ name: 'PaxHeader/entry', mode: 0o644, size: text.length, mtime, type: 'x' }), text, pad(text.length), main];
}

// Depth first: each folder's whole contents come right after it, before anything outside it. GNU tar sets a
// folder's time once it meets an entry outside that folder; an entry for the folder that came later would move the
// time again (found on the first Linux run: folders arrived with the time of unpacking).
export function depthFirst(a, b) {
  const x = a.path.split('/'), y = b.path.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return x.length - y.length;
}

const seconds = st => Math.max(0, Math.min(OCTAL_MAX, Math.floor(Number(st.mtimeMs) / 1000)));

// The tar stream of one try: the lists, the project folder, folders and files depth first, then the links.
// stats is filled in as it goes: entries (members, pax headers not counted), bytes (the files' sizes), vanished.
async function* tarStream({ root, entries, lists, executable, rootStat, stats }) {
  const mtime = seconds(rootStat);
  for (const [name, lines] of [[LIST_NAMES.folders, lists.folders], [LIST_NAMES.paths, lists.paths]]) {
    const text = Buffer.from(lines.map(l => `${l}\n`).join(''), 'utf8');
    stats.entries += 1; stats.bytes += text.length;
    yield* [...headers({ name, mode: 0o644, size: text.length, mtime, type: '0' }), text, pad(text.length)];
  }
  stats.entries += 1;
  yield* headers({ name: `${PROJECT}/`, mode: 0o755, mtime, type: '5' });
  const ordered = [...entries.filter(e => e.type !== 'link').sort(depthFirst), ...entries.filter(e => e.type === 'link').sort(depthFirst)];
  for (const e of ordered) {
    checkName(e.path);
    const name = `${PROJECT}/${e.path}`;
    if (e.type === 'dir') {
      stats.entries += 1;
      yield* headers({ name: `${name}/`, mode: 0o755, mtime: seconds(e.st), type: '5' });
    } else if (e.type === 'link') {
      stats.entries += 1;
      yield* headers({ name, mode: 0o777, mtime: seconds(e.st), type: '2', linkname: e.link });
    } else {
      yield* await fileEntry({ root, e, name, executable, stats });
    }
  }
}

// One regular file: opened without following a link, checked to be the very file the walk saw (one name, same
// identity), read to its end. Its size must not change while it is read. A file gone since the walk is left out,
// as rsync leaves out a file that vanished. Returns [] or one descriptor, which expand() turns into the header and
// the bytes, read in 64 KB pieces as the stream asks.
async function fileEntry({ root, e, name, executable, stats }) {
  let fh;
  try { fh = await fs.promises.open(path.join(root, e.path), fs.constants.O_RDONLY | NO_FOLLOW); }
  catch (err) {
    if (err?.code === 'ENOENT') { stats.vanished += 1; return []; }
    throw new Changed();                         // a link now (ELOOP), or no longer readable: walk again
  }
  let st;
  try { st = await fh.stat(); } catch { await fh.close(); throw new Changed(); }
  if (!st.isFile() || st.nlink !== 1 || st.ino !== e.st.ino || st.dev !== e.st.dev) { await fh.close(); throw new Changed(); }
  const first = Buffer.alloc(Math.min(READ, st.size));
  let got = 0;
  try {
    while (got < first.length) {
      const { bytesRead } = await fh.read(first, got, first.length - got, got);
      if (!bytesRead) break;
      got += bytesRead;
    }
  } catch { await fh.close(); throw new Changed(); }
  if (got !== first.length) { await fh.close(); throw new Changed(); }
  const exec = executable === 'shebang' ? first[0] === 0x23 && first[1] === 0x21 : (st.mode & 0o100) !== 0;
  stats.entries += 1; stats.bytes += st.size;
  return [{ fh, st, first, name, exec }];
}

// Turns fileEntry's descriptor into its header, its bytes and its padding, reading the rest as the stream asks;
// then tar's end (two empty blocks) and the padding to a whole record.
async function* expand(chunks) {
  let length = 0;
  const count = b => { length += b.length; return b; };
  for await (const c of chunks) {
    if (Buffer.isBuffer(c)) { yield count(c); continue; }
    const { fh, st, first, name, exec } = c;
    try {
      for (const h of headers({ name, mode: exec ? 0o755 : 0o644, size: st.size, mtime: seconds(st), type: '0' })) yield count(h);
      yield count(first);
      let pos = first.length;
      const buf = Buffer.alloc(READ);
      while (pos < st.size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(READ, st.size - pos), pos);
        if (!bytesRead) throw new Changed();     // shorter than it was
        yield count(Buffer.from(buf.subarray(0, bytesRead)));
        pos += bytesRead;
      }
      if ((await fh.read(Buffer.alloc(1), 0, 1, pos)).bytesRead) throw new Changed();   // longer than it was
      yield count(pad(st.size));
    } finally { await fh.close().catch(() => {}); }
  }
  yield count(Buffer.alloc(2 * BLOCK));
  const rest = (RECORD - (length % RECORD)) % RECORD;
  if (rest) yield Buffer.alloc(rest);
}

// Packs the project into the file out. walk(): the walk's entries ({ entries } of walkProject with collect); it is
// called again before each new try. lists: leaveOutLists(). executable: 'bit' (the owner's execute bit) or
// 'shebang' (a file that starts with #!, for a system without such a bit). Returns { sha256 (of the bytes in out,
// which are the bytes sent), packBytes, entries, bytes (the files' sizes added up), vanished }.
export async function packProject({ root, walk, lists, out, executable = 'bit', tries = PACK_TRIES }) {
  for (let i = 0; i < tries; i++) {
    const entries = walk(i);
    const rootStat = fs.lstatSync(root);
    const stats = { entries: 0, bytes: 0, vanished: 0 };
    const hash = crypto.createHash('sha256');
    let packBytes = 0;
    const count = async function* (source) {
      for await (const c of source) { hash.update(c); packBytes += c.length; yield c; }
    };
    try {
      await pipeline(expand(tarStream({ root, entries, lists, executable, rootStat, stats })), zlib.createGzip(), count,
        fs.createWriteStream(out, { mode: 0o600 }));
      return { sha256: hash.digest('hex'), packBytes, ...stats };
    } catch (e) {
      if (!(e instanceof Changed)) throw e;
    }
  }
  throw new Error('Nothing was copied: files in the project kept changing while Doorway packed them; copy again once they are still.');
}
