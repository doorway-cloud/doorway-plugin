// cli-plugin/plugin/lib/platform/darwin.mjs
// Everything the plugin knows only about macOS, in one place: the trusted programs, the first-use requirements,
// the browser opener, the computer name, the secret store and what `doorway setup` needs. The rest of the code
// asks PLATFORM (index.mjs) for these, so another system is added by filling in its own file.
//
// keychain.mjs imports PROGRAMS from here and this file imports keychain() from there. Each side uses the other
// only inside a function, never while the modules load, so the order they load in doesn't matter. keychain.mjs
// stays at its own path because the tests swap exactly that file for a fake in every process they start.

import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { keychain } from '../keychain.mjs';
import { POSIX_FILES, posixQuoted, posixShown, posixSshEnv } from './posix-files.mjs';

const run = promisify(execFile);

// Full paths, never looked up on PATH: a project can't put its own ssh or open in front of these.
export const PROGRAMS = Object.freeze({
  ssh: '/usr/bin/ssh',
  'ssh-keygen': '/usr/bin/ssh-keygen',
  rsync: '/usr/bin/rsync',
  security: '/usr/bin/security',
  open: '/usr/bin/open',
  scutil: '/usr/sbin/scutil',
});

export const DARWIN = Object.freeze({
  id: 'darwin',
  label: 'Mac',                 // "this Mac"
  here: 'this Mac',             // "this Mac has v20.11.1", "on this Mac"
  key: 'mac',                   // its name in a build's settings (systems)
  needs: 'a Mac',               // "The Doorway beta needs a Mac"
  supported: true,
  programs: PROGRAMS,
  // How the engine's own copy reaches a server (doorway_sync): with the trusted rsync above.
  copy: Object.freeze({ way: 'rsync' }),
  // Private files by file mode, the shown form of a path, the engine's ssh environment, and a POSIX find (posix-files.mjs).
  files: POSIX_FILES,
  shown: posixShown,
  quoted: posixQuoted,
  sshEnv: posixSshEnv,
  hasFind: true,
  // Checked at first use, in this order; the first one missing is the line the owner sees.
  requirements: Object.freeze([
    Object.freeze({ file: PROGRAMS.rsync, missing: `Doorway needs Apple's rsync (${PROGRAMS.rsync}), which comes with macOS, and this Mac doesn't have it.` }),
    Object.freeze({ file: PROGRAMS.ssh, missing: `Doorway needs ssh (${PROGRAMS.ssh}), which comes with macOS, and this Mac doesn't have it.` }),
  ]),

  openUrl: url => new Promise((resolve, reject) =>
    execFile(PROGRAMS.open, [url], { timeout: 15000 }, e => (e ? reject(e) : resolve()))),

  // The name set in System Settings, as scutil prints it, or null; sshkey.mjs cleans it into a label.
  async computerName() {
    try {
      const { stdout } = await run(PROGRAMS.scutil, ['--get', 'ComputerName'], { timeout: 5000 });
      return stdout.trim() || null;
    } catch { return null; }    // no computer name
  },

  // The sign-in's store: the login keychain, through security(1).
  secretStore: options => keychain(options),

  setup: Object.freeze({
    // Folders a Mac's terminal usually has on PATH, in the order tried. Only those on PATH and writable are used.
    candidateDirs: home => ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local', 'bin'), path.join(home, 'bin')],
    pathSeparator: ':',
  }),
});
