// cli-plugin/plugin/lib/platform/posix-files.mjs
// What the Mac layer and the Linux layer say about private files and about the paths shown to people (piece WIN1b).
// The Windows layer answers the same questions with access lists (winacl.mjs); this is today's behaviour, as it was:
//
// - makePrivate and isPrivate are the file mode (0700 for a folder, 0600 for a file) and the mode check.
// - keepPrivate does nothing here. The callers set the modes themselves where they make a file or a folder (mode
//   0600 or 0700 when it is created, a chmod after), and a check that refused a folder the owner made with another
//   mode (a .ssh folder with mode 0755, say) would change what happens today. So on a Mac and on Linux the
//   question has no new effect.
// - shown gives a path under the home folder the way it has always been shown: ~/<path>.
// - sshEnv is the small fixed environment the engine's own ssh and rsync get.

import fs from 'node:fs';

const myUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

export const POSIX_FILES = Object.freeze({
  // true when the mode was set.
  makePrivate(file, kind) { fs.chmodSync(file, kind === 'folder' ? 0o700 : 0o600); return true; },

  // A real file or folder of this user's that no one else may read or change.
  isPrivate(file) {
    try {
      const st = fs.lstatSync(file);
      return !st.isSymbolicLink() && (st.mode & 0o077) === 0 && (myUid() === null || st.uid === myUid());
    } catch { return false; }
  },

  // The callers already set modes where they create things; nothing more is asked or refused here.
  keepPrivate() {},

  // Only the Windows layer has a sentence for ssh refusing a key that others can read.
  unprotectedKeyLine: null,
});

export const posixShown = (relative, _home) => `~/${relative}`;

// The environment of the engine's own ssh and rsync: this exact object, since the first copy.
export const posixSshEnv = home => ({ PATH: '/usr/bin:/bin', HOME: home, LANG: 'C', LC_ALL: 'C' });

// A path as it may stand inside a command shown to people: as it is.
export const posixQuoted = path => path;
