// cli-plugin/plugin/lib/platform/linux.mjs
// Everything the plugin knows only about Linux, in one place, as darwin.mjs is for macOS: the trusted programs,
// the first-use requirements, the browser opener, the secret store (a private file, filestore.mjs) and what
// `doorway setup` needs. WSL is Linux to Node.js, but it has its own layer here (WSL, below) with its own word in a
// build's list (wsl), because a shell in WSL can start Windows programs, which plain Linux cannot: a build can be
// open on Linux and not on WSL. LINUX is the layer for this computer (platform/index.mjs takes it for Node's id
// "linux"): the WSL layer inside WSL, plain Linux anywhere else. Whether a build is open on either is the build's
// own list (systems), not this file.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { paths } from '../constants.mjs';
import { fileStore, onWindowsDisk } from '../filestore.mjs';
import { POSIX_FILES, posixQuoted, posixShown, posixSshEnv } from './posix-files.mjs';
import { ADDRESS_REFUSED, OPEN_WAIT_MS, SAFE_ADDRESS, windowsOpener } from './windows-opener.mjs';

const runnable = file => { try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; } };

// Full paths, never looked up on PATH: a project can't put its own ssh in front of these. Each is the first of
// /usr/bin/<name> and /bin/<name> that exists, else /usr/bin/<name> (and the first-use check then names that path).
export function programsFor(exists = runnable) {
  const pick = name => [`/usr/bin/${name}`, `/bin/${name}`].find(exists) || `/usr/bin/${name}`;
  return Object.freeze(Object.fromEntries(['ssh', 'ssh-keygen', 'rsync', 'xdg-open'].map(n => [n, pick(n)])));
}

export const PROGRAMS = programsFor();

// The line for a program that is missing, with the package that has it on Ubuntu and Debian.
const missing = (name, file, pkg) =>
  `Doorway needs ${name} (${file}) and this computer doesn't have it. Install it with your system's package manager (on Ubuntu or Debian: sudo apt install ${pkg}).`;

export function requirementsFor(programs) {
  return Object.freeze([
    Object.freeze({ file: programs.ssh, missing: missing('ssh', programs.ssh, 'openssh-client') }),
    Object.freeze({ file: programs['ssh-keygen'], missing: missing('ssh-keygen', programs['ssh-keygen'], 'openssh-client') }),
    Object.freeze({ file: programs.rsync, missing: missing('rsync', programs.rsync, 'rsync') }),
  ]);
}

// The plain Linux layer's line inside WSL. There this computer's layer is WSL (below), so only a caller that picks
// the plain layer by hand sees it: the plain layer never runs its xdg-open opener inside WSL.
export const WSL_LINE = 'Doorway does not run inside WSL yet; use it from Windows itself or from a Linux computer.';
export const WSL_INTEROP = '/proc/sys/fs/binfmt_misc/WSLInterop';
export const OS_RELEASE = '/proc/sys/kernel/osrelease';

// Whether this Linux is WSL, from facts a project can't change: WSL's interop switch exists, or the kernel's
// release names Microsoft. WSL_DISTRO_NAME and WSL_INTEROP may add a yes (a project's settings can set them, and
// a yes only adds WSL's own checks, or WSL's refusal in a build not open on it), never a no. exists and read are
// injectable for tests.
export function isWsl({ exists = fs.existsSync, read = f => fs.readFileSync(f, 'utf8'), env = process.env } = {}) {
  try { if (exists(WSL_INTEROP)) return true; } catch { /* can't tell from this one */ }
  try { if (/microsoft/i.test(String(read(OS_RELEASE)))) return true; } catch { /* no such file */ }
  return Boolean(env?.WSL_DISTRO_NAME || env?.WSL_INTEROP);
}

// Starts the opener with the address as its one argument, no shell. On a desktop with its own helper xdg-open
// hands the address over and ends at once: status 0 is "opened", any other status or no such program is a failure
// (and the engine then tells the owner the address). On a desktop without such a helper xdg-open runs the browser
// itself and ends only when the browser is closed. So an opener that is still running after waitMs counts as
// "opened", and it is never stopped from here: a time limit that stops it would close the owner's browser in the
// middle of the approval. It runs apart from the engine (detached, nothing shared), so it also outlives it.
// args: the opener's arguments for an address (the address alone, for xdg-open).
export function openUrlWith(opener, { waitMs = 3000, args = url => [url] } = {}) {
  return url => new Promise((resolve, reject) => {
    let child, timer, settled = false;
    const settle = e => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (e) reject(e); else resolve();
    };
    try { child = spawn(opener, args(url), { stdio: 'ignore', detached: true }); } catch (e) { settle(e); return; }
    child.unref();
    child.on('error', settle);
    child.on('exit', (code, signal) => settle(code === 0 ? null : new Error(`the opener ended with ${signal || `status ${code}`}`)));
    // The timer is what keeps the program waiting for the answer (the opener itself is set apart above and holds
    // nothing open): without it a program with nothing else to do would end before the opener's status arrives.
    timer = setTimeout(() => settle(null), waitMs);
  });
}

// ---- WSL. WSL has no browser of its own: the approval page opens in Windows' browser, through WSL's bridge to
// Windows programs, with Windows PowerShell by its full path on WSL's usual mount of the Windows disk. It is never
// looked up on PATH (a project can put its own powershell.exe there) and no other mount point is tried: the bridge
// can be off and the disk mounted elsewhere, and then the start fails and the engine tells the owner the address.
export const WINDOWS_POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
export const WSL_OPEN_WAIT_MS = OPEN_WAIT_MS;
export { ADDRESS_REFUSED, SAFE_ADDRESS };

// The one Windows opener (windows-opener.mjs, shared with the Windows layer): its one fixed PowerShell command
// with the address, as an argument array and no shell. Like xdg-open above it is never stopped by a time limit, and still
// running after waitMs counts as opened.
export const windowsOpenerWith = (powershell = WINDOWS_POWERSHELL, { waitMs = WSL_OPEN_WAIT_MS } = {}) => windowsOpener(powershell, { waitMs });

// A folder on a Windows disk as WSL mounts it (/mnt/c, /mnt/d/…): by default Windows keeps no Linux file modes
// there, so a file can't be made private, and Doorway keeps neither its sign-in nor its key in one.
export { onWindowsDisk };
export const windowsDiskLine = where =>
  `Doorway won't keep its sign-in or its SSH key in ${where}, which is on a Windows disk where files can't be made private; use a home folder on the Linux disk.`;
const realOrAsIs = p => { try { return fs.realpathSync(p); } catch { return p; } };

// The home folder, its .ssh folder or this build's files folder on a Windows disk, by its real path (a link from the
// Linux disk to /mnt/c counts): the line, or null. Asked at first use, before a key or a sign-in is made.
export function homeOnWindowsDisk({ home = os.homedir(), realpath = realOrAsIs } = {}) {
  const p = paths(home);
  for (const folder of [p.home, p.sshDir, p.doorway]) {
    const real = realpath(folder);
    if (onWindowsDisk(real)) return windowsDiskLine(real);
  }
  return null;
}

const PLAIN = {
  id: 'linux',
  label: 'Linux',
  here: 'this computer',        // "on this computer": a Linux computer is not called "this Linux"
  key: 'linux',                 // its name in a build's settings (systems)
  needs: 'Linux',               // "The Doorway beta needs a Mac or Linux"
  supported: true,
  programs: PROGRAMS,
  // Checked at first use, in this order; the first one missing is the line the owner sees.
  requirements: requirementsFor(PROGRAMS),
  // Private files by file mode, the shown form of a path, the engine's ssh environment, and a POSIX find (posix-files.mjs).
  files: POSIX_FILES,
  shown: posixShown,
  quoted: posixQuoted,
  sshEnv: posixSshEnv,
  hasFind: true,

  // One line when Doorway can't run on this Linux, or null: inside WSL the WSL layer runs, never this one.
  notHere: deps => (isWsl(deps) ? WSL_LINE : null),

  // xdg-open with the address as one argument. When it is missing or fails, the engine tells the owner the address.
  // It is never stopped by a time limit (openUrlWith says why).
  openUrl: openUrlWith(PROGRAMS['xdg-open']),

  // No name of its own beside the host name, which sshkey.mjs then uses.
  computerName: async () => null,

  // The sign-in's store: a file only the owner can read, `credential` in this build's files folder.
  secretStore: (options = {}) => fileStore({ dir: options.dir || paths().doorway }),

  // The deny rule beside the ones every system has: Claude Code may not read the sign-in file, even through @.
  denyRules: filesDir => [`Read(~/${filesDir}/credential*)`],

  setup: Object.freeze({
    // Folders a Linux terminal usually has on PATH, in the order tried. Only those on PATH and writable are used.
    candidateDirs: home => [path.join(home, '.local', 'bin'), path.join(home, 'bin'), '/usr/local/bin'],
    pathSeparator: ':',
  }),
};

// Plain Linux.
export const PLAIN_LINUX = Object.freeze(PLAIN);

// WSL: Linux's programs, first-use lines, words for "this computer", sign-in file, deny rule and setup folders, with
// its own name and word (wsl) in a build's list, Windows' browser, and no home folder on a Windows disk.
export const WSL = Object.freeze({
  ...PLAIN,
  label: 'WSL',
  key: 'wsl',
  needs: 'WSL',               // "The Doorway beta needs a Mac or WSL"

  // The home folder (or its .ssh or files folder) on a Windows disk, where nothing can be kept private.
  notHere: deps => homeOnWindowsDisk(deps),

  // Windows PowerShell with the opener's one fixed command, through WSL's bridge. When it is missing, switched off or fails, or the
  // address has a character it does not take, the engine tells the owner the address.
  openUrl: windowsOpenerWith(),

  // Linux's file, refused on a Windows disk or where a file's modes are not kept (filestore.mjs, linuxDisk).
  secretStore: (options = {}) => fileStore({ dir: options.dir || paths().doorway, linuxDisk: {} }),
});

// The layer for these facts (injectable as for isWsl), and the one for this computer.
export const layerFor = deps => (isWsl(deps) ? WSL : PLAIN_LINUX);
export const LINUX = layerFor();
