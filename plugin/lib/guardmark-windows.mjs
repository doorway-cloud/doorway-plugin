// cli-plugin/plugin/lib/guardmark-windows.mjs
// The Windows half of the guard's mark (piece CDXW): is this folder real and private to the owner's Windows account.
// lib/guardmark.mjs loads this file only on Windows, and only when a mark is written or taken, because the guard's
// wrapper loads guardmark.mjs on every tool call of every kind and this file pulls in winacl.mjs and the Windows layer.
//
// It asks the same two questions as the rest of the engine (winacl.mjs): whoami.exe for the owner's account number
// (once per process), icacls.exe /save for the folder's access list. Both are started by their full path from the layer
// (platform/win32.mjs), with an argument array, no shell and no window, and every start has a time limit. The guard has
// 10 seconds in all (Codex stops its hook then and lets the call through), so the programs of one call share 7 seconds
// and none gets more than 3: a program that is not answered in time counts as "could not read the list", and the call
// is refused. The engine has no such hard limit, and takes the same ones.
//
// What is changed here: only a folder the guard makes itself (create: true), with winacl's makePrivate, read back. A
// folder is never made private on the engine's side: it only looks.

import fs from 'node:fs';
import { PROGRAMS, WHOAMI } from './platform/win32.mjs';
import { runProgram, winAcl } from './winacl.mjs';

export const PROGRAM_MS = 3000;
export const TOTAL_MS = 7000;
// A start with less time than this left is not made.
const LEAST_MS = 300;
// winacl's phrase for a list that icacls did not give, or gave in a form this code does not read.
const UNREAD = 'its access list could not be read';

// whoami, icacls: the programs' full paths; start: how a program is started (tests give a stand-in; it gets the time
// it may take); now: the clock the time limits are read from; look, tmpdir: as winAcl takes them.
export function windowsChecks({ whoami = WHOAMI, icacls = PROGRAMS.icacls, start = runProgram, now = Date.now,
  look = file => fs.lstatSync(file), tmpdir } = {}) {
  let until = Infinity;
  const run = (file, args) => {
    const left = until - now();
    if (left < LEAST_MS) return { status: null, stdout: '' };
    return start(file, args, { timeoutMs: Math.min(PROGRAM_MS, left) });
  };
  const acl = winAcl({ whoami, icacls, run, look, tmpdir });

  // Everything asked inside fn shares one time limit (TOTAL_MS).
  function within(fn) {
    until = now() + TOTAL_MS;
    try { return fn(); } finally { until = Infinity; }
  }

  // null when the folder is a real folder private to the owner; else { why, checked }: one short phrase, and whether the
  // folder was looked at (checked: it is a link, not a folder, or its list lets others in) or could not be (the owner's
  // account number or the list was not given, in time or at all). A link or a junction is refused before any program
  // starts: icacls would follow it (Node.js says isSymbolicLink for both).
  // make: a folder whose list does not pass is made private, and read back.
  function check(dir, { make = false } = {}) {
    let st;
    try { st = look(dir); } catch (e) { return { why: `it could not be looked at (${e?.code || 'error'})`, checked: false }; }
    if (st.isSymbolicLink()) return { why: 'it is a link, and Doorway follows none here', checked: true };
    if (!st.isDirectory()) return { why: 'it is not a folder', checked: true };
    try { acl.ownerSid(); } catch { return { why: 'whoami.exe gave no account number', checked: false }; }
    let why = acl.problem(dir);
    if (why !== null && make) {
      try { acl.makePrivate(dir, 'folder'); } catch { /* the read-back below says what is still wrong */ }
      why = acl.problem(dir);
    }
    return why === null ? null : { why, checked: why !== UNREAD };
  }

  return { within, check };
}
