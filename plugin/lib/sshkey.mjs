// cli-plugin/plugin/lib/sshkey.mjs
// The laptop's SSH key (~/.ssh/doorway_ed25519), its SHA256 fingerprint and the
// device name the approval page shows next to it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { LABEL_RE } from './constants.mjs';
import { PLATFORM } from './platform/index.mjs';

const run = promisify(execFile);

// "ssh-ed25519 AAAA... comment" -> { type, base64 } (comment dropped).
export function parsePublicKey(line) {
  const parts = String(line).trim().split(/\s+/);
  if (parts.length < 2 || !/^[A-Za-z0-9+/]+={0,3}$/.test(parts[1])) throw new Error('not an OpenSSH public key');
  const blob = Buffer.from(parts[1], 'base64');
  // The blob starts with the key type as an SSH string: uint32 length, then the name.
  if (blob.length < 4) throw new Error('public key is too short');
  const n = blob.readUInt32BE(0);
  if (n > 64 || blob.length < 4 + n || blob.subarray(4, 4 + n).toString('latin1') !== parts[0]) {
    throw new Error('public key type does not match its data');
  }
  return { type: parts[0], base64: parts[1] };
}

// OpenSSH's SHA256 fingerprint: base64 of SHA-256 over the key blob, no padding.
export function fingerprint(line) {
  const { base64 } = parsePublicKey(line);
  const digest = crypto.createHash('sha256').update(Buffer.from(base64, 'base64')).digest('base64');
  return 'SHA256:' + digest.replace(/=+$/, '');
}

// The checker logs labels reduced to [\w .@-]; keep them inside that set so the
// page, the list and the logs all show the same name.
export function cleanLabel(name) {
  const ascii = String(name ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '');
  const label = ascii.replace(/[^A-Za-z0-9_ .@-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
  return LABEL_RE.test(label) ? label : 'Laptop';
}

// The system's own computer name when it has one (PLATFORM.computerName), else the host name.
export async function deviceName() {
  const name = PLATFORM.computerName ? await PLATFORM.computerName() : null;
  if (name) return cleanLabel(name);
  return cleanLabel(os.hostname().replace(/\.local$/, ''));
}

const TEMP_KEPT_MS = 10 * 60_000;              // a key is made in well under a second; older copies were left behind
const tempName = file => `${file}.new-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;

// The three names tempName() and ssh-keygen give the temporary files, and nothing else: <key>.new-<pid>-<8 hex>
// (the private half being made), the same with .pub (its public half, from ssh-keygen), and <key>.pub.new-<pid>-<8
// hex> (the public half being written in place). The real key, its .pub, a .bak, another key's temporary and any
// look-alike name don't match.
export function leftoverKeyName(name, keyFile) {
  const k = path.basename(keyFile).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${k}(?:\\.new-[1-9]\\d{0,9}-[0-9a-f]{8}(?:\\.pub)?|\\.pub\\.new-[1-9]\\d{0,9}-[0-9a-f]{8})$`).test(name);
}

// A copy of the key that a process killed while making it, or while writing the public half, left under a
// temporary name: removed on the next start, since the deny rules name only the key itself
// (Read(~/.ssh/doorway_ed25519)). The guard hook's rule matches the temporary names too. Only plain files are
// removed, and only those older than TEMP_KEPT_MS: a younger one may be another process's, still in use.
export function removeLeftoverKeys(p, now = Date.now()) {
  let names = [];
  try { names = fs.readdirSync(p.sshDir).filter(n => leftoverKeyName(n, p.key)); } catch { return 0; }
  let removed = 0;
  for (const n of names) {
    const f = path.join(p.sshDir, n);
    try {
      const st = fs.lstatSync(f);
      if (st.isFile() && now - st.mtimeMs > TEMP_KEPT_MS) { fs.unlinkSync(f); removed += 1; }
    } catch { /* gone already */ }
  }
  return removed;
}

// The public half is written whole under a temporary name, then renamed into place, so a reader never sees half.
function writePublic(p, text) {
  const tmp = tempName(p.pub);
  try { fs.writeFileSync(tmp, text, { mode: 0o644 }); fs.renameSync(tmp, p.pub); } finally { fs.rmSync(tmp, { force: true }); }
}

// Make the key if it's missing, or reuse it. Never overwrites a private key. Both builds use this one key, and
// two of them can sign in at the same moment: the key is made under a name of this process's own and linked into
// place, which fails if the other one got there first; then its key is used.
// On Windows (PLATFORM.files, winacl.mjs) the .ssh folder is made private to the owner's account before ssh-keygen
// writes into it (a new key takes its folder's access list, os-check.md D5f), the new key's own list is checked
// before it is put in place, and the key in place is checked every time, since Windows' ssh refuses a key that
// other accounts can read. Where a list does not pass, one sentence names the file and nothing is used. On the
// other systems these calls do nothing (platform/posix-files.mjs).
export async function ensureKey(p, label, keygen = PLATFORM.programs['ssh-keygen'], files = PLATFORM.files) {
  fs.mkdirSync(p.sshDir, { recursive: true, mode: 0o700 });
  files?.keepPrivate(p.sshDir, 'folder', p.sshDir);
  removeLeftoverKeys(p);
  let created = false;
  if (!fs.existsSync(p.key)) {
    const tmp = tempName(p.key);
    try {
      await run(keygen, ['-q', '-t', 'ed25519', '-N', '', '-C', label, '-f', tmp], { timeout: 30000, windowsHide: true });
      files?.keepPrivate(tmp, 'file', p.key);
      try { fs.linkSync(tmp, p.key); created = true; } catch (e) { if (e.code !== 'EEXIST') throw e; }
      if (created) fs.renameSync(`${tmp}.pub`, p.pub);      // the public half of the key that is now in place
    } finally {
      for (const f of [tmp, `${tmp}.pub`]) fs.rmSync(f, { force: true });
    }
    if (!created) writePublic(p, (await run(keygen, ['-y', '-f', p.key], { timeout: 30000 })).stdout.trim() + ' ' + label + '\n');
  } else if (!fs.existsSync(p.pub)) {
    const { stdout } = await run(keygen, ['-y', '-f', p.key], { timeout: 30000 });
    writePublic(p, stdout.trim() + ' ' + label + '\n');
  }
  files?.keepPrivate(p.key, 'file', p.key);
  const line = fs.readFileSync(p.pub, 'utf8').trim();
  const { type, base64 } = parsePublicKey(line);
  if (type !== 'ssh-ed25519') throw new Error(`${p.pub} is not an ed25519 key`);
  return { publicKey: `${type} ${base64}`, fingerprint: fingerprint(line), created };
}
