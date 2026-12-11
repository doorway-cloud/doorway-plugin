// cli-plugin/plugin/lib/winacl.mjs
// Private files and folders on Windows, by their access list (piece WIN1b). Node's file modes do nothing there
// (nodejs.org/api/fs.html, "File modes"), so a file is private when its access list lets in only the owner's own
// account, and, as Windows' own ssh accepts on a private key (os-check.md D5c), SYSTEM and Administrators.
//
// Who the owner is comes from whoami.exe as an account number (a SID, S-1-5-21-…), never from %USERNAME% or another
// environment variable, which a project's settings can set. icacls.exe makes a path private and reads its list
// back. Every program is started by its full path, with an argument array, no shell and no window. Nothing here
// trusts its own work: a list is read back after it is set, and only a list that passes the check counts.
//
// The list is read back with icacls /save, which writes it in Windows' own text form for access lists (SDDL): every
// account is a SID or one of SDDL's fixed short names, in every language. icacls' ordinary output names accounts
// in the computer's language ("NT-AUTORITÄT\SYSTEM"), so it is never parsed, only shown in a test's log.
//
// The sentences name the path and what to do, and say nothing about ssh, so that other parts (the guard's mark,
// for one) can use the same two questions.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SID_RE = /^S-1-[0-9-]+$/;
export const SYSTEM_SID = 'S-1-5-18';
export const ADMINISTRATORS_SID = 'S-1-5-32-544';
// SDDL's short names for the two accounts besides the owner that may stay on a private path.
const ALSO_ALLOWED = new Set([SYSTEM_SID, 'SY', ADMINISTRATORS_SID, 'BA']);
export const RUN_MS = 10000;

// One program, waited for: { status, stdout } (stdout as latin1 text: only its ASCII parts are ever read).
export function runProgram(file, args, { timeoutMs = RUN_MS } = {}) {
  const r = spawnSync(file, args, { encoding: 'latin1', timeout: timeoutMs, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.error ? null : r.status, stdout: String(r.stdout || '') };
}

// The owner's SID from `whoami /user /fo csv /nh`, which prints one line: "<computer>\<name>","<SID>". The name
// can hold any character, so only the last field is read, and it must look like a SID.
export function sidFrom(stdout) {
  const m = /"(S-1-[0-9-]+)"\s*$/.exec(String(stdout).trim());
  return m && SID_RE.test(m[1]) ? m[1] : null;
}

// The text icacls /save wrote, as a string: Windows writes it as UTF-16 (with or without its byte-order mark).
export function decodeSaved(buf) {
  const b = Buffer.from(buf);
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b.length >= 2 && b[1] === 0) return b.toString('utf16le');
  return b.toString('latin1');
}

// Why an access list in SDDL (the "D:…" line icacls /save writes) is not private to `owner`, or null when it is.
// Allowed: entries that let in the owner, SYSTEM or Administrators; entries that deny anyone (they only take
// access away); and on a folder, "creator owner" entries that apply only to what is made inside it (the maker of
// a new file is its owner). At least one entry must let the owner in. Anything else, or anything this code does
// not read, is a no.
export function sddlProblem(sddl, owner) {
  const m = /^D:([A-Z_]*)((?:\([^()]*\))*)$/.exec(String(sddl).trim());
  if (!m) return 'its access list could not be read';
  if (m[1].includes('NO_ACCESS_CONTROL')) return 'it has no access list, so every account may use it';
  const entries = [...m[2].matchAll(/\(([^()]*)\)/g)].map(x => x[1].split(';'));
  let ownerIn = false;
  for (const e of entries) {
    if (e.length !== 6) return 'its access list has an entry this check does not read';
    const [type, flags, , , , sid] = e;
    if (type === 'D') continue;
    if (type !== 'A') return 'its access list has an entry this check does not read';
    if (sid === owner) { ownerIn = true; continue; }
    // LA is SDDL's name for the computer's own built-in Administrator account (its SID ends in -500).
    if (sid === 'LA' && /^S-1-5-21-\d+-\d+-\d+-500$/.test(owner)) { ownerIn = true; continue; }
    if (ALSO_ALLOWED.has(sid)) continue;
    if (sid === 'CO' && /IO/.test(flags)) continue;
    return 'another account may use it';
  }
  return ownerIn ? null : 'your own account is not on its access list';
}

// The access list questions for one computer. whoami and icacls: the programs' full paths (the layer's); run:
// how a program is started (tests give a stand-in); tmpdir: where icacls /save writes its one small file; look: how
// a path is looked at without following a link (tests give a stand-in).
export function winAcl({ whoami, icacls, run = runProgram, tmpdir = () => os.tmpdir(), look = file => fs.lstatSync(file) } = {}) {
  let sid = null;

  // Why the path is not a real file or folder of the kind asked, or null. icacls follows a link and a junction, and
  // would then read and change the list of what it points at (a folder of the owner's somewhere else, made
  // "private" and used for the key). So a link is refused before any program starts. Node.js says isSymbolicLink
  // for a junction too.
  function kindProblem(file, kind) {
    let st;
    try { st = look(file); } catch (e) { return `it could not be looked at (${e?.code || 'error'})`; }
    if (st.isSymbolicLink()) return 'it is a link, and Doorway follows none here';
    if (kind === 'folder' ? !st.isDirectory() : !st.isFile()) return `it is not a ${kind === 'folder' ? 'folder' : 'plain file'}`;
    return null;
  }

  // The owner's SID, asked once per process. Throws one sentence when whoami gives none.
  function ownerSid() {
    if (sid) return sid;
    const r = run(whoami, ['/user', '/fo', 'csv', '/nh']);
    const found = r.status === 0 ? sidFrom(r.stdout) : null;
    if (!found) throw Object.assign(new Error('Doorway couldn\'t find out which Windows account it runs as (whoami.exe gave no account number), so it made nothing private and stopped.'), { told: true });
    sid = found;
    return sid;
  }

  // The path's access list in SDDL, or null when icacls could not read it.
  function savedList(file) {
    let dir = null;
    try {
      dir = fs.mkdtempSync(path.join(tmpdir(), 'doorway-acl-'));
      const out = path.join(dir, 'list');
      const r = run(icacls, [file, '/save', out]);
      if (r.status !== 0) return null;
      const lines = decodeSaved(fs.readFileSync(out)).split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith('D:'));
      return lines.length ? lines.at(-1) : null;
    } catch { return null; }
    finally { if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the temporary folder's own cleanup */ } } }
  }

  // Why the path is not private, or null when it is. Never throws.
  function problem(file) {
    let owner;
    try { owner = ownerSid(); } catch (e) { return e.message; }
    const list = savedList(file);
    return list === null ? 'its access list could not be read' : sddlProblem(list, owner);
  }

  // Lets in only the owner: inherited entries removed, the owner's own set to full control, and on a folder
  // passed on to everything made inside it. true when icacls ended with 0 (read the list back to be sure).
  function makePrivate(file, kind) {
    const grant = kind === 'folder' ? `*${ownerSid()}:(OI)(CI)F` : `*${ownerSid()}:F`;
    return run(icacls, [file, '/inheritance:r', '/grant:r', grant]).status === 0;
  }

  const isPrivate = file => problem(file) === null;

  // A path the engine made or uses for something private: it must be a real file or folder (no link); when its
  // list already passes, nothing is changed; else it is made private and read back. Throws one sentence that names
  // the path when it still does not pass.
  //
  // What this does not check: who the path's owner is. icacls can't say, and an owner may always change a list
  // again. A folder that another account made in the owner's home, with a list that names only the owner, passes.
  // (An account that can make folders in the owner's home has the owner's shell profile and settings too.)
  function keepPrivate(file, kind, shown = file) {
    const refuse = why => { throw Object.assign(new Error(`Doorway didn't use ${shown}, because it couldn't make it private to your Windows account (${why}): ` +
      'remove the other accounts on its Security tab in Properties, or move it aside, then try again.'), { told: true }); };
    const not = kindProblem(file, kind);
    if (not) refuse(not);
    if (problem(file) === null) return;
    let made = false, said = null;
    try { made = makePrivate(file, kind); } catch (e) { said = e.message; }
    const still = said || problem(file);
    if (made && still === null) return;
    refuse(still || 'icacls.exe failed');
  }

  return { ownerSid, isPrivate, makePrivate, keepPrivate, problem };
}
