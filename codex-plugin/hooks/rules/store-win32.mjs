// cli-plugin/plugin/hooks/rules/store-win32.mjs
// The Windows sign-in store: `credential` in Doorway's files folder, its content locked to the owner's Windows
// account (plugin/lib/dpapistore.mjs). Any program the owner runs can unlock it, the AI's own PowerShell included,
// so these rules are the only layer there. The file by any spelling of its path is store-linux.mjs's rule (it reads
// \ as / and paths.mjs reads each part as Windows does), and unlocking it ([Security.Cryptography.ProtectedData]
// with Unprotect) is shell-powershell.mjs's. This part adds what Windows' own commands do to the folder as a whole:
// - copy, pack, move or rename it with Windows' programs (Copy-Item, xcopy, robocopy, Compress-Archive, Move-Item,
//   Rename-Item, and their aliases), except as the value of a leave-out (-Exclude, /XD, /XF);
// - name it whole in a command that also reads files (Get-Content, type, Select-String, ForEach-Object, findstr,
//   certutil, [IO.File]::ReadAllText, …): `gci ~\.doorway | gc`, `gc (gci ~\.doorway).FullName`;
// - change into it (Set-Location, sl, cd, chdir, Push-Location, pushd, cmd's cd /d) and then name the file
//   (also as .\credential), a bare wildcard, or "." to one of those programs.
// Like the other stores' rules these apply on every system: the guard can't tell where a command will run. Each
// check is linear in the command's length.

import { SIGNIN_COMMAND_REASON, isFilesFolderPath, isSignInPart } from './paths.mjs';

export const REASON = SIGNIN_COMMAND_REASON;

// A program's name without its folder, module or .exe, lower-cased (C:\Windows\System32\Robocopy.exe is robocopy).
const progName = w => String(w ?? '').replace(/^.*[\\/]/, '').toLowerCase().replace(/\.exe$/, '');
// Windows' programs that copy, pack, move or rename a folder given to them.
const FOLDER_COPIERS = new Set(['copy-item', 'cpi', 'copy', 'cp', 'xcopy', 'robocopy', 'compress-archive', 'move-item', 'mi', 'move', 'mv',
  'rename-item', 'ren', 'rni', 'rename']);
// Programs and calls that read a file's content, which a folder named whole in the same command can feed.
const READERS = new Set(['get-content', 'gc', 'type', 'cat', 'select-string', 'sls', 'import-csv', 'ipcsv', 'import-clixml', 'more', 'findstr',
  'certutil', 'format-hex', 'fhx', 'foreach-object', '%', 'foreach', ...FOLDER_COPIERS]);
const DOTNET_READ = /::\s*(?:readall(?:text|bytes|lines)|readlines|openread|opentext|open)\b/i;
// Options whose value is a leave-out, never something read: Copy-Item -Exclude .doorway, robocopy /XD .doorway.
// (-Include and -Filter pick what is copied, so their values count.)
const LEAVE_OUT = /^(?:-(?:exclude|exclud|exclu|excl|exc|ex)|\/x[df])$/i;
// Moving into a folder; cmd's cd takes /d before it, Set-Location takes -Path or -LiteralPath.
const LOCATION = new Set(['set-location', 'sl', 'cd', 'chdir', 'push-location', 'pushd']);
const LOCATION_OPTION = /^(?:\/d|-(?:path|literalpath|lp|pspath))$/i;

// The command as Windows paths read it: \ as /, quotes, back-ticks and cmd's ^ gone. -Path:value is the value.
const plain = command => command.replace(/[`^]/g, '').replace(/\\/g, '/').replace(/["'\u2018\u2019\u201c\u201d]/g, '');
const value = w => w.replace(/^-[A-Za-z][\w-]*:/, '');
const statements = text => text.split(/[;&\n\r]+/).map(s => s.split(/[\s,(){}|]+/).filter(Boolean)).filter(s => s.length);
const namesFolder = w => !/[*?[{]/.test(w) && isFilesFolderPath(value(w));
// The place of the folder that the location command at k moves into, or -1.
const entered = (words, k) => {
  if (!LOCATION.has(progName(words[k]))) return -1;
  let j = k + 1;
  while (j < words.length && j <= k + 2 && LOCATION_OPTION.test(words[j])) j += 1;      // at most two: cd /d, sl -Path
  return j < words.length && namesFolder(words[j]) ? j : -1;
};
const enters = (words, k) => entered(words, k) >= 0;

// Checks on the whole command text.
export function commandProblem(command) {
  if (typeof command !== 'string' || !command) return null;
  const all = statements(plain(command));
  let inside = false, readsHere = false, namedElsewhere = false;
  for (const words of all) {
    // Where the statement names the folder whole: not as a leave-out's value, and not as the folder it moves into.
    const named = namedAt(words);
    // A copier given the folder, wherever it stands in the statement (& robocopy …), or a reader in the same one.
    const first = words.findIndex(w => FOLDER_COPIERS.has(progName(w)));
    if (first >= 0 && named.some(k => k > first)) return REASON;
    const reads = words.some(w => READERS.has(progName(w)) || DOTNET_READ.test(w));
    readsHere ||= reads;
    if (reads && named.length) return REASON;
    namedElsewhere ||= named.length > 0;
    // Inside the folder: the file by name (.\credential too), a bare wildcard, or "." to a reader.
    for (let k = 0; k < words.length; k++) {
      if (enters(words, k)) { inside = true; continue; }
      if (!inside) continue;
      const w = words[k].replace(/^(?:\.\/+)+/, '');
      if (!w.includes('/') && (isSignInPart(w) || /^\.?[*?]+$/.test(w))) return REASON;
      if (/^\.(?:\/\*?)?$/.test(words[k]) && readsHere) return REASON;
    }
  }
  // The folder named whole in one statement, and read in another: $f = gci ~\.doorway; $f | gc.
  return readsHere && namedElsewhere ? REASON : null;
}

// The places of a statement's words that name the folder whole, in one pass. Left out: the value of a leave-out
// (-Exclude .doorway; robocopy's /XD and /XF take every word up to the next option), and the folder a location
// command moves into (cd ~\.doorway, cd /d …, Set-Location -Path …), which the rules for inside it judge.
function namedAt(words) {
  const at = [];
  let leaving = false, into = -1;
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (/^\/x[df]$/i.test(w)) { leaving = true; continue; }
    if (/^[-/]/.test(w) && !/^\/x[df]:/i.test(w)) leaving = false;
    const target = entered(words, k);
    if (target >= 0) into = target;
    const skip = leaving || k === into || /^\/x[df]:/i.test(w) || (k > 0 && LEAVE_OUT.test(words[k - 1]));
    if (!skip && namesFolder(w)) at.push(k);
  }
  return at;
}

// The whole-text checks above see every simple command; nothing more per segment.
export function segmentProblem() { return null; }
