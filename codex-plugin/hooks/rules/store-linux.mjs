// cli-plugin/plugin/hooks/rules/store-linux.mjs
// The Linux sign-in store: a private file, `credential` in Doorway's files folder (plugin/lib/filestore.mjs). A
// command is refused when it names that file (or its temporaries) by any spelling paths.mjs reads, when it reads
// the files folder whole (tar, zip, cp, rsync, grep -r, find -exec, xargs and the like), or when it changes into
// the folder and then names the file, a bare wildcard or the folder as ".". Naming hosts.json, ssh_config or
// known_hosts there stays allowed: the deploy runs ssh -F ~/<files folder>/ssh_config. These rules apply on every
// system, like the other stores': the guard can't tell where a command will run. Each check is linear in the
// command's length.

import { SIGNIN_COMMAND_REASON, isFilesFolderPath, isSignInPart, isSignInPath } from './paths.mjs';

export const REASON = SIGNIN_COMMAND_REASON;

const progName = w => (w ?? '').replace(/^.*[/\\]/, '').toLowerCase().replace(/\.exe$/, '');
// Programs that read, copy, pack, move or link a whole folder given to them. Windows' own copiers (Copy-Item,
// robocopy, xcopy and the like, which reach the folder in WSL by its Windows path too) are store-win32.mjs's, which
// knows their leave-outs; cmd's mklink is here with ln.
const FOLDER_READERS = new Set(['tar', 'bsdtar', 'gtar', 'zip', '7z', '7za', '7zz', 'rar', 'cpio', 'pax', 'rsync', 'scp', 'sftp', 'rclone',
  'cp', 'mv', 'ln', 'ditto', 'grep', 'egrep', 'fgrep', 'zgrep', 'rg', 'ag', 'ack', 'base64', 'xxd', 'od', 'strings', 'mklink']);
// Options whose value is a leave-out or a filter, never something read: rsync --exclude .doorway.
const LEAVE_OUT = /^--(exclude|include|filter|exclude-from|include-from|exclude-dir|include-dir)$/;
const FIND_RUNS = /^-(exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/;

// The command's words with quotes and backslash escapes gone, and again with \ read as / (a Windows path).
function variants(command) {
  const plain = command.replace(/\\(.)/g, '$1').replace(/["']/g, '');
  const windows = command.replace(/\\/g, '/').replace(/["']/g, '');
  return plain === windows ? [plain] : [plain, windows];
}
const words = text => text.split(/[\s=:<>|;&()`@]+/).filter(Boolean);
// cd, pushd, tar -C, and wsl --cd (wsl.exe --cd ~/.doorway cat credential).
const changesDir = (w, next) => ((w === 'cd' || w === 'pushd' || w === '-C' || w === '--directory' || w.toLowerCase() === '--cd') && isFilesFolderPath(next)) ||
  (/^--directory=/.test(w) && isFilesFolderPath(w.slice('--directory='.length)));

// Checks on the whole command text.
export function commandProblem(command) {
  if (typeof command !== 'string' || !command) return null;
  for (const text of variants(command)) {
    const all = words(text);
    if (all.some(w => /[/]/.test(w) && isSignInPath(w))) return REASON;
    // The folder named whole, with xargs anywhere: ls ~/.doorway | xargs cat.
    if (/\bxargs\b/.test(text) && all.some(w => !/[*?[{]/.test(w) && isFilesFolderPath(w))) return REASON;
    // cd ~/.doorway, then credential, cred*, *, or a reader of "."
    const split = text.split(/[\s;&|()]+/).filter(Boolean);
    const at = split.findIndex((w, i) => changesDir(w, split[i + 1]));
    if (at >= 0) {
      const after = split.slice(at + 2);
      if (after.some(w => !w.includes('/') && (isSignInPart(w) || /^\.?[*?]+$/.test(w)))) return REASON;
      if (after.some(w => /^\.\/?\*?$/.test(w)) && split.some(w => FOLDER_READERS.has(progName(w)) || progName(w) === 'find')) return REASON;
    }
  }
  return null;
}

// Checks on one simple command, wrappers stripped: a program that reads whole folders, given the files folder.
export function segmentProblem(s) {
  if (typeof s !== 'string' || !s) return null;
  const w = s.split(/\s+/);
  const name = progName(w[0]);
  if (name === 'find') {
    // Only find's starting points (the words before its first option or test) are folders it walks.
    let start = 1;
    while (start < w.length && /^-([HLP]|O\d|D)$/.test(w[start])) start += w[start] === '-D' ? 2 : 1;   // find -L ~/.doorway
    let end = start;
    while (end < w.length && !/^[-(!\\]/.test(w[end])) end += 1;
    return w.some(x => FIND_RUNS.test(x)) && w.slice(start, end).some(x => isFilesFolderPath(x)) ? REASON : null;
  }
  if (!FOLDER_READERS.has(name)) return null;
  for (let k = 1; k < w.length; k++) {
    if (LEAVE_OUT.test(w[k - 1])) continue;
    // PowerShell's -Path:<folder> carries its value in the same word.
    const value = w[k].startsWith('-') ? (/^-[A-Za-z][\w-]*:(.+)$/.exec(w[k]) || [])[1] : w[k];
    if (value && isFilesFolderPath(value)) return REASON;
  }
  return null;
}
