// cli-plugin/plugin/lib/platform/win32.mjs
// Everything the plugin knows only about Windows, in one place, as darwin.mjs and linux.mjs are for theirs: the
// trusted programs, the first-use requirements, the browser opener, the secret store (a file whose content Windows
// locks to the owner's account, dpapistore.mjs), what `doorway setup` can do and how the engine's copy goes.
// Part two (piece WIN1b) added the access lists that make a file private (winacl.mjs), the shown form of a path,
// the environment of the engine's own ssh and the deny rule for the sign-in file; the word windows is in the
// team's build's list of systems only.
//
// Every program is a full path under the fixed folder C:\Windows, never looked up on PATH and never taken from an
// environment variable (SystemRoot, windir): a project's own settings can set both. A computer whose Windows is
// installed elsewhere (rare) is told so at first use, and nothing runs.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { paths } from '../constants.mjs';
import { dpapiStore } from '../dpapistore.mjs';
import { winAcl } from '../winacl.mjs';
import { ADDRESS_REFUSED, OPEN_WAIT_MS, SAFE_ADDRESS, openerArgs, windowsOpener } from './windows-opener.mjs';

export const WINDOWS_DIR = 'C:\\Windows';
const at = (...parts) => path.win32.join(WINDOWS_DIR, ...parts);

// No rsync: Windows has none, and the engine's own copy packs the project instead (copy, below).
export const PROGRAMS = Object.freeze({
  ssh: at('System32', 'OpenSSH', 'ssh.exe'),
  'ssh-keygen': at('System32', 'OpenSSH', 'ssh-keygen.exe'),
  powershell: at('System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  icacls: at('System32', 'icacls.exe'),
});

// whoami.exe gives the owner's account number (winacl.mjs). It is a program of the layer, but not one of PROGRAMS:
// that list is what the first-use check and the tools may use, and Windows always has this one.
export const WHOAMI = at('System32', 'whoami.exe');

// Microsoft's pages don't promise that the OpenSSH client is installed (it is an optional feature), so its line
// says where to add it. Windows PowerShell 5.1 ships with Windows.
const OPENSSH_LINE = name => `Doorway needs Windows' ${name} (${PROGRAMS[name]}) and this computer doesn't have it. Add it in Settings, System, Optional features: "OpenSSH Client".`;
export const REQUIREMENTS = Object.freeze([
  Object.freeze({ file: PROGRAMS.ssh, missing: OPENSSH_LINE('ssh') }),
  Object.freeze({ file: PROGRAMS['ssh-keygen'], missing: OPENSSH_LINE('ssh-keygen') }),
  Object.freeze({ file: PROGRAMS.powershell, missing: `Doorway needs Windows PowerShell (${PROGRAMS.powershell}), which comes with Windows, and this computer doesn't have it.` }),
]);

export const NO_WINDOWS_DIR_LINE = `Doorway runs Windows' own programs from ${WINDOWS_DIR}, and this computer has no such folder (Windows may be installed elsewhere), so it can't run here yet.`;
const isFolder = f => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };

// ---- The browser opener: windows-opener.mjs, the one file Windows and WSL share (the address check and the fixed
// PowerShell command). Its names stay here for the code and tests that ask this layer.
export { ADDRESS_REFUSED, OPEN_WAIT_MS, SAFE_ADDRESS, openerArgs };

// Windows PowerShell with the one fixed command, as an argument array, no shell, no window (windows-opener.mjs).
export const openUrlWith = (powershell = PROGRAMS.powershell, options = {}) => windowsOpener(powershell, { waitMs: OPEN_WAIT_MS, ...options });

// What Windows PowerShell gets when the sign-in store starts it: a small fixed environment, nothing from the
// engine's own (a project can set PSModulePath to a folder of its own modules, or PATH to its own programs).
export const POWERSHELL_ENV = Object.freeze({
  SystemRoot: WINDOWS_DIR,
  windir: WINDOWS_DIR,
  PATH: [at('System32'), WINDOWS_DIR, at('System32', 'WindowsPowerShell', 'v1.0')].join(';'),
  PSModulePath: at('System32', 'WindowsPowerShell', 'v1.0', 'Modules'),
});

// The sentence for an ssh that refuses a key other accounts can read ("UNPROTECTED PRIVATE KEY FILE"), instead of ssh's
// own text. Signing in again goes through the access-list check of the key (sshkey.mjs), which makes it private again.
export const UNPROTECTED_KEY_LINE = 'Windows\' ssh found the SSH key readable by other Windows accounts and did not use it: sign in again, and Doorway makes the key private to your account again or says why it can\'t.';

// Private files and folders by access list. No program starts until one of them is asked about a path.
export const FILES = Object.freeze({ ...winAcl({ whoami: WHOAMI, icacls: PROGRAMS.icacls }), unprotectedKeyLine: UNPROTECTED_KEY_LINE });

// A path under the home folder as the owner sees it on Windows: the full path with backslashes (Windows' ssh and
// PowerShell 5.1 do not expand ~ in the argument of -F, os-check.md D5e). relative uses / between its parts.
export const windowsShown = (relative, home = os.homedir()) => path.win32.join(home, ...String(relative).split('/'));

// A path inside a command shown to people (a PowerShell or cmd line): in double quotes when it has a character that
// would split or change it.
export const windowsQuoted = file => (/[\s&()^%!;,='\[\]{}$`]/.test(file) ? `"${file}"` : file);

// What the engine's own ssh gets as its environment: Windows' own folders by their fixed names (never a variable of
// the project's) and the home folder. No PATH look-up of any other program is needed.
export const windowsSshEnv = home => ({
  SystemRoot: WINDOWS_DIR,
  windir: WINDOWS_DIR,
  PATH: [at('System32'), WINDOWS_DIR, at('System32', 'OpenSSH')].join(';'),
  USERPROFILE: home,
  HOME: home,
});

export const WIN32 = Object.freeze({
  id: 'win32',
  label: 'Windows',
  here: 'this computer',        // "on this computer"
  key: 'windows',               // its name in a build's settings (systems)
  needs: 'Windows',             // "The Doorway beta needs a Mac or Windows"
  supported: true,              // open in the team's build only (docs/opening-a-system.md); the beta build leaves it out
  programs: PROGRAMS,
  // Checked at first use, in this order; the first one missing is the line the owner sees.
  requirements: REQUIREMENTS,
  // How the engine's own copy reaches a server (doorway_sync): Windows has no rsync, so the engine packs the project
  // and the server's rsync finishes (sync/transport-pack.mjs). Sent as base64 text until the first test on a real
  // Windows machine shows that its ssh passes bytes through unharmed; a file is executable when it starts with #!.
  copy: Object.freeze({ way: 'pack', send: 'base64', executable: 'shebang' }),

  // One line when Windows' own folder is not C:\Windows, or null. isDir is injectable for tests.
  notHere: ({ isDir = isFolder } = {}) => (isDir(WINDOWS_DIR) ? null : NO_WINDOWS_DIR_LINE),

  // Windows PowerShell with the opener's one fixed command. When it fails, or the address has a character it does not take, the
  // engine tells the owner the address.
  openUrl: openUrlWith(),

  // No name of its own beside the host name, which sshkey.mjs then uses.
  computerName: async () => null,

  // Private files by access list, the shown form of a path, a quoted path, the engine's ssh environment, and no POSIX
  // find (the engine runs the issuer search itself).
  files: FILES,
  shown: windowsShown,
  quoted: windowsQuoted,
  sshEnv: windowsSshEnv,
  hasFind: false,
  // Paths inside an ssh settings file are written in double quotes with forward slashes and doubled % (sshconfig.mjs),
  // since the engine starts ssh.exe with an argument array and there is no rsync to split a path.
  sshPathQuoting: true,

  // The sign-in's store: `credential` in this build's files folder, locked to the owner's Windows account, in a
  // folder that only the owner's account may use (winacl.mjs). onProblem: told one sentence when it can't unlock it.
  secretStore: (options = {}) => dpapiStore({ dir: options.dir || paths().doorway, powershell: PROGRAMS.powershell, env: POWERSHELL_ENV,
    files: FILES, onProblem: options.onProblem }),

  // The deny rule beside the ones every system has, in the shape Linux has: Claude Code may not read the sign-in file,
  // even through @. NOT TRIED on Windows: Claude Code's pages don't say whether ~ in a rule is the Windows home
  // folder (the first test on a real Windows machine must try it, with the file open in a session).
  denyRules: filesDir => [`Read(~/${filesDir}/credential*)`],

  setup: Object.freeze({
    // No folder: a link needs Developer Mode on Windows, and the deploy does not need the terminal command.
    candidateDirs: () => [],
    pathSeparator: ';',
    none: 'On Windows, setup puts no command in the terminal yet (a link needs Developer Mode); the deploy does not need it.',
  }),
});
