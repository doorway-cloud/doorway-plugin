// cli-plugin/plugin/lib/dpapistore.mjs
// The sign-in on Windows: `credential` in this build's files folder, whose content Windows has locked to the
// owner's account (Microsoft's name: DPAPI, ProtectedData with the scope CurrentUser), with the same three calls as
// keychain() and fileStore(): save, load and remove.
//
// What the lock is worth: another Windows account that reads the file, or a copy of it on another computer, gets
// nothing. Any program run as the owner can unlock it, the AI's own PowerShell included, because Windows does not
// tie the lock to one program. So on Windows the guard is the only layer between the AI and the sign-in.
//
// Node.js can't call DPAPI, so the engine starts Windows PowerShell for it, by its full path. The command line is
// one fixed text (PROTECT or UNPROTECT below) that nothing from the file, the project or the AI is ever part of;
// the value goes in on standard input and comes back on standard output as base64 (so that the console's code
// page can't change a letter), never in an argument, which other programs can read. PowerShell gets a small fixed
// environment, no window and 20 seconds. A save writes the locked text to a new temporary file in the same folder
// (created, never opened when it already exists) and renames it over `credential`, so a reader sees the old
// sign-in or the new one. No value from the file, standard input or standard output ever goes into an error, a
// log line or a process argument, and neither does PowerShell's own error text.
//
// File modes do nothing on Windows: the folder's and the file's access lists are made and checked by `files`
// (winacl.mjs, which runs icacls.exe). A save makes the folder private to the owner's account, so what is made in it
// is too, and checks the new file before it is put in place; a load checks the file before it is read. A list that
// does not pass is one sentence that names the file, and the file is not used.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FILE_NAME, MAX_BYTES, isTempName } from './filestore.mjs';

export { FILE_NAME };
export const MAX_FILE_BYTES = 65536;            // the locked file: a sign-in of MAX_BYTES, locked and in base64, fits
export const MAX_OUTPUT = 262144;               // what is read of PowerShell's standard output
export const POWERSHELL_MS = 20000;
const TEMP_KEPT_MS = 60_000;                    // a save takes a few seconds; older temporaries were left behind
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

// The fixed arguments before the script. -ExecutionPolicy Bypass because a script passed with -Command is not a
// script file, but some PCs' policies still stop it; the script itself never changes.
export const POWERSHELL_ARGS = Object.freeze(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']);
// The two fixed scripts, one line each, single quotes only (an argument with a double quote is read differently
// by Windows PowerShell's own command-line parser). Each reads all of standard input as base64, locks or unlocks
// it for this Windows account, writes base64 to standard output and ends with 0; anything that fails ends with 1
// and prints nothing.
// No cmdlet anywhere, only .NET calls and the language's own words. Measured on a real Windows machine (Windows
// Server 2025, November 20, 2026, test/windows-real.test.mjs): with the usual `Add-Type -AssemblyName
// System.Security` and the small fixed environment, PowerShell was not done after 40 seconds, with or without
// standard input (a cmdlet makes PowerShell look for the command in its modules); with the caller's whole
// environment the same script took 1.9 seconds; this script, with the small fixed environment, 0.3 seconds. So
// never add a cmdlet here. The library that holds the lock is loaded by its full signed name, the one of every
// .NET Framework 4 (Windows PowerShell 5.1 runs on no other).
export const LOCK_LIBRARY = 'System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a';
const script = call => `$ErrorActionPreference = 'Stop'; try { [void][System.Reflection.Assembly]::Load('${LOCK_LIBRARY}'); ` +
  '$in = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); ' +
  `$out = [System.Security.Cryptography.ProtectedData]::${call}($in, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
  '[Console]::Out.Write([Convert]::ToBase64String($out)); exit 0 } catch { exit 1 }';
export const PROTECT = script('Protect');
export const UNPROTECT = script('Unprotect');

// The folder as the owner knows it: ~\… when it is in the home folder.
function shown(p) {
  const home = os.homedir();
  return p.startsWith(home + path.sep) ? `~${path.sep}${p.slice(home.length + 1)}` : p;
}

// Runs PowerShell with one of the fixed scripts and text on standard input: its standard output, or an error that
// says only how it ended.
export function runPowerShell(powershell, fixedScript, input, { env, timeoutMs = POWERSHELL_MS } = {}) {
  return new Promise((resolve, reject) => {
    let child, timer, out = '', tooMuch = false, done = false;
    const finish = (e, value) => { if (done) return; done = true; clearTimeout(timer); if (e) reject(e); else resolve(value); };
    try {
      child = spawn(powershell, [...POWERSHELL_ARGS, fixedScript], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...env }, windowsHide: true });
    } catch (e) { finish(new Error(`Windows PowerShell could not be started (${e.code || 'error'})`)); return; }
    timer = setTimeout(() => { try { child.kill(); } catch { /* ended */ } finish(new Error('Windows PowerShell took longer than 20 seconds')); }, timeoutMs);
    child.stdout.setEncoding('latin1');
    child.stdout.on('data', d => { if (tooMuch) return; out += d; if (out.length > MAX_OUTPUT) { tooMuch = true; out = ''; } });
    child.on('error', e => finish(new Error(`Windows PowerShell could not be started (${e.code || 'error'})`)));
    child.on('close', (code, signal) => {
      if (code === 0 && !tooMuch) finish(null, out);
      else finish(new Error(`Windows PowerShell ended with ${tooMuch ? 'too much output' : signal || `status ${code}`}`));
    });
    // A program that ends before it reads its input makes this write fail; how it ended decides, on 'close'.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

// powershell: the full path of Windows PowerShell (the layer's); env: what it gets as its environment (the layer's
// fixed one); files: the layer's private-file questions (keepPrivate(path, 'file' or 'folder', shown)), none in the
// tests that don't look at access lists; onProblem: told one sentence when a sign-in on disk can't be used and load
// gives null (standard error by default); timeoutMs only for tests.
export function dpapiStore({ dir, powershell, env = {}, files = null, now = Date.now, timeoutMs = POWERSHELL_MS,
  onProblem = line => { try { process.stderr.write(`${line}\n`); } catch { /* nowhere to say it */ } } } = {}) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('The sign-in store needs an absolute folder.');
  if (typeof powershell !== 'string' || !powershell) throw new Error('The sign-in store needs the path of Windows PowerShell.');
  const file = path.join(dir, FILE_NAME);
  const run = (fixedScript, input) => runPowerShell(powershell, fixedScript, input, { env, timeoutMs });
  const folderLine = why => new Error(`Doorway won't keep its sign-in in ${shown(dir)} because ${why}; move it aside and sign in again.`);
  const fileLine = why => new Error(`Doorway won't use its sign-in file ${shown(file)} because ${why}; remove it and sign in again.`);
  const UNUSABLE = `Doorway couldn't unlock its sign-in in ${shown(file)} (it may come from another Windows account or computer), so you need to sign in again.`;
  const unusable = () => { try { onProblem(UNUSABLE); } catch { /* the line is a courtesy */ } return null; };

  // The folder must be a real folder, not a link or a junction (lstat says both are links). false when it is
  // missing and create is false.
  function folder(create) {
    if (create) { try { fs.mkdirSync(dir, { recursive: true }); } catch { /* told below */ } }
    let st;
    try { st = fs.lstatSync(dir); } catch (e) {
      if (e.code === 'ENOENT' && !create) return false;
      throw folderLine('it can\'t be made');
    }
    if (st.isSymbolicLink()) throw folderLine('it is a link');
    if (!st.isDirectory()) throw folderLine('it is not a folder');
    // Only a save makes the folder private (and says so when it can't): a load looks at the file itself below.
    if (create) files?.keepPrivate(dir, 'folder', shown(dir));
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

  // Why the file can't be used, or null: a regular file, not a link, at most MAX_FILE_BYTES.
  function problem(st) {
    if (st.isSymbolicLink()) return 'it is a link';
    if (!st.isFile()) return 'it is not a plain file';
    if (st.size > MAX_FILE_BYTES) return 'it is larger than a sign-in';
    return null;
  }

  return {
    async save(credential) {
      const text = JSON.stringify(credential);
      if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES) throw new Error('The sign-in is too large for its file.');
      folder(true);
      clearTemps();
      let locked;
      try { locked = String(await run(PROTECT, Buffer.from(text, 'utf8').toString('base64'))).trim(); } catch (e) {
        throw new Error(`Doorway couldn't lock its sign-in with Windows (${e.message}).`);
      }
      if (!BASE64.test(locked) || locked.length > MAX_FILE_BYTES) throw new Error('Doorway couldn\'t lock its sign-in with Windows (PowerShell gave something else than the locked sign-in).');
      const tmp = path.join(dir, `${FILE_NAME}.${crypto.randomBytes(8).toString('hex')}.tmp`);
      let fd = null;
      try {
        fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL);
        // The new file's own access list is checked before a byte is written (it took the folder's list).
        files?.keepPrivate(tmp, 'file', shown(tmp));
        fs.writeSync(fd, locked);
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
      files?.keepPrivate(file, 'file', shown(file));     // one sentence, and the file is not read, when other accounts may use it
      let fd, text;
      try { fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)); } catch (e) {
        if (e.code === 'ENOENT') return null;          // removed since the look above
        throw fileLine(e.code === 'ELOOP' ? 'it is a link' : 'it can\'t be read');
      }
      try {
        // What was opened is checked again: a save may have renamed a new one into place since the look above.
        const again = problem(fs.fstatSync(fd));
        if (again) throw fileLine(again);
        const buf = Buffer.alloc(MAX_FILE_BYTES + 1);
        let n = 0, got;
        while (n < buf.length && (got = fs.readSync(fd, buf, n, buf.length - n, n)) > 0) n += got;
        if (n > MAX_FILE_BYTES) throw fileLine('it is larger than a sign-in');
        text = buf.subarray(0, n).toString('latin1').trim();
      } finally { fs.closeSync(fd); }
      if (!BASE64.test(text)) return unusable();       // damaged: PowerShell never sees it
      let out;
      try { out = String(await run(UNPROTECT, text)).trim(); } catch { return unusable(); }
      if (!BASE64.test(out)) return unusable();
      let value;
      try { value = JSON.parse(Buffer.from(out, 'base64').toString('utf8')); } catch { return unusable(); }
      return value && typeof value === 'object' && !Array.isArray(value) ? value : unusable();
    },

    async remove() {
      if (!folder(false)) return;
      try { fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw new Error(`Doorway couldn't remove its sign-in file ${shown(file)} (${e.code || 'error'}).`); }
      clearTemps(true);
    },
  };
}
