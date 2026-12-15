// cli-plugin/plugin/lib/guardmark.mjs
// The mark that shows the guard ran, for an AI tool whose hook can be off without a word (Codex: an untrusted hook is
// skipped, and a hook that crashes or times out lets the call through; learn.chatgpt.com/docs/hooks,
// codex-rs/hooks/src/events/pre_tool_use.rs). For each call of one of this build's own tools, the guard's wrapper
// (hooks/adapters/codex.mjs) writes one small file into <this build's files folder>/guard/: the tool's name, a SHA-256
// of the call's arguments in a fixed form (JSON with sorted keys), the session's folder from the hook input (cwd,
// which comes from the AI tool, not from the AI) and the time. Before a tool runs, the engine takes a mark with the
// same tool name and arguments hash that is at most HOST.guardMark.maxAgeMs old, removes it, and uses its folder as
// the folder the AI tool gave (project.mjs). No mark: the tool does nothing and says how to trust the hooks.
//
// What a mark proves: that this build's guard program ran for a call of that tool with these arguments in that folder.
// What it does not prove: that the guard checked any other call (a shell command, a file change, another server's
// tool), or that a refusal it gave was obeyed. And the AI can forge one wherever it may write this folder: Codex's
// default sandbox lets the AI's shell write only the project, /tmp and $TMPDIR (codex-rs/protocol/src/permissions.rs,
// workspace_write_template), so it can't there; with full access, or a command the owner approves outside the
// sandbox, it can.
//
// What the trust rests on, per system. On the systems with file modes: the marks folder is a real folder of this account with mode
// 0700 and a mark is a plain file of this account with no group or world bits. On Windows there are no modes, so the
// folder's access list is the gate (lib/guardmark-windows.mjs, winacl.mjs): this build's files folder and guard/ inside
// it must be real folders (no link, no junction) whose list lets in only the owner's account, SYSTEM and Administrators;
// then only those can make, change or remove a file there, and a mark is accepted as a plain file with one name, small
// and of the shape the guard writes. A file the guard makes there inherits the folder's list (measured on a real
// Windows machine), so no program is started per mark. Not checked on Windows: who owns the file (icacls can't say), and
// an Administrator, SYSTEM or the owner's own program, which can forge a mark, as with full access on a system with file modes.
//
// Only node: built-ins and the constants: the guard's wrapper loads this file too, so it must load fast and fail never.
// The Windows half is a separate file that is loaded only on Windows, only when a mark is written or taken.

import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BRAND, FILES_SHOWN } from './constants.mjs';

export const MARK_DIR = 'guard';
const MARK_NAME = /^[0-9a-f]{32}\.mark$/;
const MARK_MAX_BYTES = 8192;
// How deep a call's arguments may nest for their fixed form, as the guard reads another tool's (adapters/claude-code.mjs).
export const MAX_NESTING = 64;
// A mark written a little "later" than the engine's clock is still taken; one far in the future is not a mark.
const CLOCK_SLACK_MS = 60 * 1000;

export const marksFolder = p => path.join(p.doorway, MARK_DIR);

// The arguments in a fixed form: JSON with every object's keys sorted, so the hook and the engine reach the same text
// from the same value whatever order the keys came in. Throws on what JSON can't hold and on nesting deeper than
// MAX_NESTING.
export function canonicalJson(value, depth = 0) {
  if (depth > MAX_NESTING) throw new Error('nested too deeply');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') { if (!Number.isFinite(value)) throw new Error('not JSON'); return JSON.stringify(value); }
  if (Array.isArray(value)) return `[${value.map(v => canonicalJson(v, depth + 1)).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k], depth + 1)}`).join(',')}}`;
  }
  throw new Error('not JSON');
}

export const argsHash = args => crypto.createHash('sha256').update(canonicalJson(args ?? {}), 'utf8').digest('hex');

// What the engine says when a call has no mark, or the marks folder can't be trusted.
export const NO_MARK = trustHooks => `${BRAND}'s safety check didn't run. ${trustHooks}`;
// The guard did check this very call (same tool, same arguments), but longer ago than the limit. Codex runs the hook
// before it asks the owner to approve the call, so an approval answered late finds the mark too old. The hooks are
// fine then, and telling the owner to trust them again would send them to the wrong place (seen on November 21,
// 2026: the answer came 16 minutes after the check, and the old limit was 15).
export const LATE_MARK = maxAgeMs => {
  const minutes = Math.round(maxAgeMs / 60000);
  return `${BRAND}'s safety check expired after ${minutes} minutes. Retry the same call with the same arguments. No settings need to change.`;
};
// Only a mark this recent makes the answer "late". A mark left days ago (a call the owner denied, and no Doorway call
// since) says nothing about whether the hooks run today: the owner may have taken back their trust meanwhile.
const LATE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const NOT_PRIVATE = `Nothing was done: Doorway's guard marks folder (${FILES_SHOWN}/${MARK_DIR}) is a link, or others can read or change it, so its marks can't be trusted. Remove that folder; the guard makes it again.`;
// The same for Windows, naming the folder that failed (the files folder or guard/ in it) by its full path and why. The
// advice is the engine's own for a path it could not make private (winacl.mjs): the Security tab is where an owner
// looks. When the folder could not be checked at all (Windows' own programs gave no answer), the sentence says that
// and gives no advice about accounts.
const notPrivateWindows = (dir, { why, checked }) => (checked
  ? `Nothing was done: ${dir} is not private to your Windows account (${why}), so Doorway's guard marks can't be trusted. ` +
    'Remove the other accounts on its Security tab in Properties, or move it aside, then try again.'
  : `Nothing was done: Doorway could not check that ${dir} is private to your Windows account (${why}), so its guard marks can't be trusted. Try again.`);
export const NOT_CHECKED = 'Nothing was done: Doorway could not load its check of the guard\'s marks folder, so its marks can\'t be trusted.';
// An error whose message is a sentence for the owner (the guard's wrapper puts it into its refusal).
const sentence = message => Object.assign(new Error(message), { markSentence: true });

const own = st => typeof process.getuid !== 'function' || st.uid === process.getuid();

// The folder is a real folder (not a link), this account's, and closed to everyone else (mask: the mode bits that
// must be off).
function privateFolder(dir, mask) {
  const st = fs.lstatSync(dir);
  return st.isDirectory() && !st.isSymbolicLink() && own(st) && (st.mode & mask) === 0;
}

// The Windows checks (guardmark-windows.mjs), loaded once, on Windows, when a mark is written or taken. The engine's
// gate loads them before it takes a mark (markGate); the guard's wrapper does before it writes one (prepareMark in
// hooks/adapters/codex.mjs), since writeMark is not asynchronous. A test hands its own in (windows).
let loaded = null;
export async function loadWindowsChecks() {
  if (loaded) return loaded;
  try { loaded = (await import('./guardmark-windows.mjs')).windowsChecks(); } catch { throw sentence(NOT_CHECKED); }
  return loaded;
}

// Windows: the files folder, then guard/ in it, each a real folder private to the owner. With create, they are made
// (and made private when the list does not pass); the files folder is checked before anything is made inside it, so
// a link in its place is refused before a folder is made behind it. Without create, nothing is made or changed, and
// where there is no guard/ at all there is no mark to trust: null, before any program starts (the owner then reads how
// to trust the hooks, whatever the files folder's list says). Returns the marks folder.
function windowsFolder(p, dir, { create, windows }) {
  const w = windows || loaded;
  if (!w) throw sentence(NOT_CHECKED);
  if (!create) {
    try { fs.lstatSync(dir); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; }     // another error: the check says
  }
  return w.within(() => {
    for (const d of [p.doorway, dir]) {
      if (create) {
        // Made only where nothing is there: whatever is there (a link or a junction too) is left to the check below.
        let there = true;
        try { fs.lstatSync(d); } catch { there = false; }
        if (!there) { try { fs.mkdirSync(d, { recursive: d === p.doorway }); } catch (e) { if (e.code !== 'EEXIST') throw e; } }
      }
      const not = w.check(d, { make: create });
      if (not) throw sentence(notPrivateWindows(d, not));
    }
    return dir;
  });
}

// The marks folder, made when create is true: this build's files folder must not be a link nor writable by others,
// and guard/ inside it must be 0700 (on Windows: see windowsFolder). Returns the folder, or null when it isn't there
// (and create is false). Throws NOT_PRIVATE (a sentence about the folder, on Windows) when it can't be trusted.
function folder(p, { create, platform, windows }) {
  const dir = marksFolder(p);
  if (platform === 'win32') return windowsFolder(p, dir, { create, windows });
  if (create) {
    fs.mkdirSync(p.doorway, { recursive: true, mode: 0o700 });
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  try {
    if (!privateFolder(p.doorway, 0o022) || !privateFolder(dir, 0o077)) throw new Error(NOT_PRIVATE);
  } catch (e) {
    if (e.code === 'ENOENT' && !create) return null;
    if (e.message === NOT_PRIVATE) throw e;
    throw new Error(NOT_PRIVATE);
  }
  return dir;
}

// The guard's side: one new mark for a call of tool (its short name, doorway_…) with these arguments, in the session
// folder cwd. Throws when it can't (the wrapper then refuses the call).
// platform and windows only for tests (the system's checks and the stand-in for the Windows ones).
export function writeMark({ p, tool, args, cwd, now = Date.now(), platform = process.platform, windows }) {
  if (typeof tool !== 'string' || !tool) throw new Error('no tool');
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error('no session folder');
  const hash = argsHash(args);              // arguments it can't read refuse the call before anything is written
  const dir = folder(p, { create: true, platform, windows });
  const body = JSON.stringify({ v: 1, tool, args_sha256: hash, cwd, at: now });
  if (Buffer.byteLength(body) > MARK_MAX_BYTES) throw new Error('session folder too long');
  const file = path.join(dir, `${crypto.randomBytes(16).toString('hex')}.mark`);
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeSync(fd, body); } finally { fs.closeSync(fd); }
  return file;
}

const drop = file => { try { fs.unlinkSync(file); return true; } catch { return false; } };

// A mark's content, or null for a file that is no mark of ours (not a plain private file of this account, too big,
// not the shape the guard writes). On Windows the file's own mode says nothing (it is always readable and writable
// there): the folder's list, checked before, is what keeps others out, so the file must only be a plain file with one name.
function readMark(file, platform) {
  const st = fs.lstatSync(file);
  const closed = platform === 'win32' || (own(st) && (st.mode & 0o077) === 0);
  if (!st.isFile() || st.nlink !== 1 || !closed || st.size > MARK_MAX_BYTES) return null;
  let m;
  try { m = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  if (!m || m.v !== 1 || typeof m.tool !== 'string' || typeof m.args_sha256 !== 'string' || typeof m.cwd !== 'string' ||
    !path.isAbsolute(m.cwd) || !Number.isFinite(m.at)) return null;
  return m;
}

// The engine's side: takes (removes) the oldest fresh mark for this tool and these arguments and returns its session
// folder. Removes every mark that is too old, or no mark of ours, on the way. Throws NO_MARK(trustHooks) when there is
// none, LATE_MARK(maxAgeMs) when the only marks for this very call were too old (but under a day), NOT_PRIVATE (or the
// Windows sentence) when the folder can't be trusted.
export function takeMark({ p, tool, args, maxAgeMs, trustHooks, now = Date.now(), platform = process.platform, windows }) {
  const hash = argsHash(args);
  const dir = folder(p, { create: false, platform, windows });
  if (!dir) throw new Error(NO_MARK(trustHooks));
  const found = [];
  let late = false;
  for (const name of fs.readdirSync(dir)) {
    if (!MARK_NAME.test(name)) continue;
    const file = path.join(dir, name);
    let m;
    try { m = readMark(file, platform); } catch { continue; }       // gone meanwhile: another engine took it
    const age = m ? now - m.at : NaN;
    if (!m || !(age >= -CLOCK_SLACK_MS && age <= maxAgeMs)) {
      // Too old, but for this very call and within a day: the guard ran, the answer came late. A mark from the future
      // is not one, and neither is one older than LATE_WINDOW_MS.
      if (m && age > maxAgeMs && age <= LATE_WINDOW_MS && m.tool === tool && m.args_sha256 === hash) late = true;
      drop(file);
      continue;
    }
    if (m.tool === tool && m.args_sha256 === hash) found.push({ file, m });
  }
  found.sort((a, b) => a.m.at - b.m.at);
  // Two engines may reach for the same mark: the one whose removal succeeds has it.
  for (const { file, m } of found) if (drop(file)) return m.cwd;
  throw new Error(late ? LATE_MARK(maxAgeMs) : NO_MARK(trustHooks));
}

// The session folder of the call running now, for project.mjs; undefined outside a marked call (and always in a
// package that has no marks).
const callStore = new AsyncLocalStorage();
export const callFolder = () => callStore.getStore()?.folder;

// A tool that runs only with a mark (tools/index.mjs wraps every tool so, in a package whose HOST has guardMark).
// name: the tool's short name; needsProjectDir: its schema requires project_dir; paths: () => paths().
export function markGate(name, fn, { host, paths, needsProjectDir = false, now = () => Date.now(), platform = process.platform, windows }) {
  return async (args = {}, progress, request) => {
    if (needsProjectDir && (typeof args?.project_dir !== 'string' || !args.project_dir)) {
      throw new Error(`Nothing was done: in ${host.name}, ${name} needs project_dir, the project folder as an absolute path.`);
    }
    if (platform === 'win32' && !windows) await loadWindowsChecks();
    const folderOfCall = takeMark({ p: paths(), tool: name, args, maxAgeMs: host.guardMark.maxAgeMs, trustHooks: host.words.trustHooks, now: now(), platform, windows });
    // The host may keep a deleted workspace in the chat even after the agent changes shell
    // directories. Login has no project_dir check of its own. Don't open the browser there.
    if (name === 'doorway_login') {
      let available = false;
      try { available = fs.statSync(folderOfCall).isDirectory(); } catch { /* missing or inaccessible */ }
      if (!available) throw new Error('This chat’s project folder is unavailable. Open the existing app folder in Codex and start a chat there. No sign-in was started.');
    }
    return callStore.run({ folder: folderOfCall }, () => fn(args, progress, request));
  };
}
