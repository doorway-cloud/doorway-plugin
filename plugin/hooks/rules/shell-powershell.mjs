// cli-plugin/plugin/hooks/rules/shell-powershell.mjs
// PowerShell's and cmd's own rules. powershellProblem is asked for every call whose shell is PowerShell, before
// the POSIX rules (which still read the same command, as before); invocationProblem is asked by the POSIX rules
// for every simple command that starts powershell, pwsh or cmd (from WSL or Git Bash), and by these rules for
// one PowerShell or cmd starts in turn. The secret names and paths come from paths.mjs, the rule for
// secret-looking variable names from shell-posix.mjs: no second list.
//
// The text is made plain first: letter case ignored, PowerShell's back-tick escape and cmd's ^ dropped, typographic
// quotes and dashes read as ' " and -, \ read as / and each path part as Windows reads it (normalisePath), and an
// -EncodedCommand decoded (once; one inside it again, or base64 that does not decode, is refused).
//
// What a text guard cannot see, and these rules do not chase: a command whose words are built while it runs
// (pieces of a name joined with + or -join, [char] arrays, Invoke-Expression of a computed string,
// & (Get-Command g*-c*nt*)), an alias made in the same command, .NET by reflection, COM objects, and a .ps1 file
// the AI writes and then runs. One cheap exception: Invoke-Expression, [scriptblock]::Create, Set-Alias and
// New-Alias in the same command as a secret file name or the environment drive are refused.
//
// Starting this build's own engine (the terminal command with mcp) is read in every place these rules reach: see
// the section "Starting the engine" below. Its lists of endings and runners are shell-posix.mjs's, not copied.
//
// Every check takes time in proportion to the text's length; nesting deeper than MAX_DEPTH is refused.

import { COMMAND_ENV_REASON, COMMAND_KEY_REASON, PRIVATE_KEY_NAME, SIGNIN_COMMAND_REASON, isFilesFolderPath, isSecretFolderName, namesEnvFile,
  namesPrivateKey, normalisePath, patternProblem, wordIsSecretPath } from './paths.mjs';
// shell-posix.mjs imports this file too; its names are used only inside functions, after both have loaded.
import { ENGINE_REASON, ENV_REASON, MAX_DEPTH, SECRET_VAR_REASON, TOO_DEEP_REASON, commandProblem, engineName, engineRunsAt, isSecretVar, isWslProgram, wslTexts } from './shell-posix.mjs';

export const SIGNIN_REASON = 'This command unlocks data that Windows keeps for the owner\'s account, where Doorway keeps its sign-in.';
export const ENCODED_REASON = 'This command carries an encoded command that the Doorway guard cannot read.';
export const DYNAMIC_REASON = 'This command builds a command while it runs, next to a secret file name or the environment, which the Doorway guard cannot check.';

class TooDeep extends Error {}

// A program's name without its folder or module (C:\Windows\System32\cmd.exe, Microsoft.PowerShell.Management\dir).
const progName = w => String(w ?? '').replace(/^.*[\\/]/, '').toLowerCase();
const WINDOWS_SHELL = /^(powershell|pwsh|cmd)(\.exe)?$/;
export const isWindowsShell = w => WINDOWS_SHELL.test(progName(w));

// Typographic quotes and dashes, which PowerShell reads as plain ones.
const plainMarks = t => t.replace(/[\u2018\u2019\u201a\u201b]/g, "'").replace(/[\u201c\u201d\u201e]/g, '"').replace(/[\u2013\u2014\u2015]/g, '-');

// ---- PowerShell's words. Statements split at ; | & newlines, braces and parentheses (script blocks and
// subexpressions are statements too) and words at white space and commas, outside quotes. '…' is verbatim ('' is
// a quote), "…" keeps its text with back-tick escapes read; a back-tick outside quotes escapes the next character.
// The text of a "…" string that holds $( ) is returned too, to be read as a command of its own.
function psStatements(text, groups = true) {
  const statements = [], subs = [];
  let words = [], word = null, i = 0;
  const end = () => { if (word !== null) words.push(word); word = null; };
  const endStatement = () => { end(); if (words.length) statements.push(words); words = []; };
  while (i < text.length) {
    const c = text[i];
    if (c === '`') {
      const n = text[i + 1];
      if (n === undefined || n === '\n' || n === '\r') end(); else word = (word ?? '') + n;
      i += 2;
      continue;
    }
    if (c === "'") {
      let j = i + 1, s = '';
      while (j < text.length) {
        if (text[j] === "'") { if (text[j + 1] === "'") { s += "'"; j += 2; continue; } break; }
        s += text[j]; j += 1;
      }
      word = (word ?? '') + s; i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1, s = '';
      while (j < text.length && text[j] !== '"') {
        if (text[j] === '`' && j + 1 < text.length) { s += text[j + 1]; j += 2; continue; }
        s += text[j]; j += 1;
      }
      if (s.includes('$(')) subs.push(s);
      word = (word ?? '') + s; i = j + 1;
      continue;
    }
    // ${env:NAME} is one variable (textProblem has judged it), not a block that holds the word env:NAME.
    if (c === '$' && text[i + 1] === '{' && /^env:/i.test(text.slice(i + 2, i + 6))) {
      const close = text.slice(i + 2, i + 264).indexOf('}');
      if (close >= 0) { word = (word ?? '') + text.slice(i, i + 3 + close); i += 3 + close; continue; }
    }
    if (!groups && '(){}'.includes(c)) { end(); words.push(c); i += 1; continue; }        // groups kept as words of their own
    if (c === '\n' || (groups ? ';|&(){}' : ';|&').includes(c)) { endStatement(); i += 1; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === ',') { end(); i += 1; continue; }
    word = (word ?? '') + c; i += 1;
  }
  endStatement();
  return { statements, subs };
}

// -Path:value is the value.
const argValue = w => w.replace(/^-[A-Za-z][\w-]*:/, '');

// A word that is a path to a secret file: the reason, by the kind of file.
function fileReason(word) {
  const w = argValue(word);
  if (!wordIsSecretPath(w)) return null;
  const base = normalisePath(w).replace(/^.*\//, '').toLowerCase();
  // The key, or its Windows short name, which takes the key name's first six letters (DOORWA~1).
  return base === PRIVATE_KEY_NAME || base.startsWith(PRIVATE_KEY_NAME.slice(0, 6)) ? COMMAND_KEY_REASON : COMMAND_ENV_REASON;
}

// The commands that set, make, remove, clear or only test an item: they show nothing of what it held, so one
// secret-looking name on the Env: drive passes with those and with no other command. (A list of the commands that
// read would miss `'Env:X_KEY' | Get-Content`, where the name reaches the reader without standing next to it.)
const ENV_WRITE_COMMANDS = new Set(['set-item', 'si', 'new-item', 'ni', 'remove-item', 'ri', 'rm', 'rmdir', 'rd', 'del', 'erase', 'clear-item', 'cli',
  'test-path']);
const LOCATION_COMMANDS = new Set(['set-location', 'sl', 'cd', 'chdir', 'push-location', 'pushd']);
// Commands that read a file's text (or copy it under another name), whose wildcards are checked like the shell's.
const READ_COMMANDS = new Set(['get-content', 'gc', 'type', 'cat', 'select-string', 'sls', 'import-csv', 'ipcsv', 'import-clixml',
  'import-powershelldatafile', 'more', 'findstr', 'copy-item', 'cp', 'copy', 'cpi', 'move-item', 'mv', 'move', 'mi', 'rename-item', 'ren', 'rni',
  'get-childitem', 'gci', 'dir', 'ls', 'get-item', 'gi', 'compress-archive']);
const DYNAMIC_COMMANDS = new Set(['invoke-expression', 'iex', 'set-alias', 'sal', 'new-alias', 'nal']);
// The Env: drive in a word: env:, env:\NAME, Environment::NAME, Microsoft.PowerShell.Core\Environment::NAME.
const ENV_DRIVE = /^(?:microsoft\.powershell\.core\/)?(?:env:|environment::)\/*(.*)$/;

// The words of a statement that may be file patterns: not the pattern Select-String or findstr searches for.
const SLS_PATHS = /^-(path|literalpath|lp|pspath|include|exclude)$/;
const SLS_OTHER = /^-(pat|enc|con|cul)/;                       // -Pattern, -Encoding, -Context, -Culture take values
function patternWords(program, args) {
  const lower = args.map(a => a.toLowerCase());
  if (program === 'select-string' || program === 'sls') {
    const named = lower.some(a => /^-pat/.test(a));
    const out = [];
    let positional = 0;
    for (let k = 0; k < args.length; k++) {
      if (lower[k].startsWith('-')) continue;
      const prev = lower[k - 1] ?? '';
      if (SLS_PATHS.test(prev)) { out.push(args[k]); continue; }
      if (SLS_OTHER.test(prev)) continue;
      positional += 1;
      if (named || positional > 1) out.push(args[k]);           // without -Pattern, the first positional word is it
    }
    return out;
  }
  if (program === 'findstr') {
    const named = lower.some(a => /^\/[cg]:/.test(a));
    let positional = 0;
    return args.filter((a, k) => !lower[k].startsWith('/') && (named || ++positional !== 1));
  }
  return args;
}

// The whole text, lower-cased and made plain: the environment by name or all of it, .NET's view of it, and the
// Windows sign-in store.
const ENV_VAR = /\$\{env:([^}]{0,256})\}|\$env:(\w{1,256})/g;
const DOTNET_ALL = /\[\s*(?:system\.)?environment\s*\]\s*::\s*getenvironmentvariables\b/;
const DOTNET_ONE = /\[\s*(?:system\.)?environment\s*\]\s*::\s*getenvironmentvariable\s*\(\s*['"]?([\w]{1,256})/g;
const PERCENT_VAR = /%([a-z_]\w{0,255})(?::[^%]{0,64})?%/g;
const BANG_VAR = /!([a-z_]\w{0,255})(?::[^!]{0,64})?!/g;
// Other views of the whole environment, in text lower-cased with \ as /: a process's own (.StartInfo.Environment,
// a ProcessStartInfo's EnvironmentVariables), WMI's Win32_Environment and wmic environment, and the registry's
// environment keys (the user's, any user's, and the machine's) in any spelling.
const ENV_VIEWS = [
  /\.startinfo\s*\.\s*environment(?:variables)?\b/,
  /\bwin32_environment\b/,
  /\bwmic(?:\.exe)?\b[^;&|\n]{0,200}?\benvironment\b/,
  /\b(?:hkcu|hkey_current_user)(?::\/*|\/+)environment\b/,
  /\b(?:hku|hkey_users)(?::\/*|\/+)[^/\s'";|&]{1,200}\/+environment\b/,
  /\b(?:hklm|hkey_local_machine)(?::\/*|\/+)system\/+(?:currentcontrolset|controlset\d{3})\/+control\/+session\s{1,8}manager\/+environment\b/,
];
// The registry's environment keys alone, for a command of a POSIX shell (reg.exe query … from WSL or Git Bash).
export const namesRegistryEnvironment = slashed => ENV_VIEWS.slice(3).some(re => re.test(slashed));
const viewsEnvironment = slashed => ENV_VIEWS.some(re => re.test(slashed)) ||
  (slashed.includes('processstartinfo') && /\.\s*environment(?:variables)?\b/.test(slashed));

// A secret-looking $env:NAME that is only set or only tested prints nothing, as `export X_TOKEN=…` and
// [ -n "$X_TOKEN" ] in the POSIX rules. The exception is kept to the places where a text guard can be sure of it
// without reading PowerShell the way PowerShell does; everywhere else the name is refused:
//  - only in a PowerShell command as it was written (exact), never in text rebuilt from another shell's words;
//  - only where nothing before the variable is a quote, a back-tick, a comment sign or a hashtable (' " ` # @{):
//    inside "…" the variable is printed whatever stands around it, and @{ $env:X_KEY = 1 } takes its VALUE as a key;
//  - set: the variable is the first thing of the command, or comes right after a ; and an assignment sign follows.
//    Not after a line break (a line goes on after a comma or an open parenthesis: `echo a,` + line break +
//    `$env:X_KEY = 1` prints it), not after ( (an assignment in parentheses gives its value back) and not after {;
//  - tested: if or while is the first thing of the command, or comes right after a ; then ( with at most -not or !
//    in front of the variable, and ) right after it. `echo if ($env:X_KEY)` and `& {$args} elseif ($env:X_KEY)`
//    print it, so the word must start a statement, and elseif never does.
const NOT_PLAIN = /['"`#]|@\{/;
const plainEnd = lower => { const m = NOT_PLAIN.exec(lower); return m ? m.index : lower.length; };
const skipBack = (s, k) => { while (k >= 0 && (s[k] === ' ' || s[k] === '\t')) k -= 1; return k; };
const startsStatement = (s, k) => { k = skipBack(s, k); return k < 0 || s[k] === ';'; };   // k: the index before the word
function setOrTested(lower, start, end, plain) {
  if (start >= plain) return false;
  const after = lower.slice(end, end + 80);
  if (startsStatement(lower, start - 1)) return /^[ \t]{0,64}(?:[-+*/%]|\?\?)?=(?!=)/.test(after);
  if (!/^[ \t]{0,64}\)/.test(after)) return false;
  let k = skipBack(lower, start - 1);
  if (lower[k] === '!') k = skipBack(lower, k - 1);
  else if (k < start - 1 && lower.slice(Math.max(0, k - 3), k + 1) === '-not') k = skipBack(lower, k - 4);
  if (lower[k] !== '(') return false;
  k = skipBack(lower, k - 1);
  const word = ['while', 'if'].find(w => lower.slice(Math.max(0, k + 1 - w.length), k + 1) === w);
  return Boolean(word) && startsStatement(lower, k - word.length);
}

function textProblem(lower, exact) {
  let plain = -1;
  for (const m of lower.matchAll(ENV_VAR)) {
    if (!isSecretVar(m[1] ?? m[2])) continue;
    if (!exact) return SECRET_VAR_REASON;
    if (plain < 0) plain = plainEnd(lower);
    if (!setOrTested(lower, m.index, m.index + m[0].length, plain)) return SECRET_VAR_REASON;
  }
  if (DOTNET_ALL.test(lower) || viewsEnvironment(lower.replace(/\\/g, '/'))) return ENV_REASON;
  for (const m of lower.matchAll(DOTNET_ONE)) if (isSecretVar(m[1])) return SECRET_VAR_REASON;
  if (lower.includes('expandenvironmentvariables')) for (const m of lower.matchAll(PERCENT_VAR)) if (isSecretVar(m[1])) return SECRET_VAR_REASON;
  if (lower.includes('protecteddata') && lower.includes('unprotect')) return SIGNIN_REASON;
  if (/convert(to|from)-securestring/.test(lower) && namesFilesFolder(lower)) return SIGNIN_REASON;
  return null;
}

// This build's files folder (or any other Doorway files folder) named in the text, the folder of the sign-in.
const namesFilesFolder = lower => lower.split(/[\s'"/\\;|&(){},$]+/).some(t => t !== '.ssh' && isSecretFolderName(t));

// The words of a statement from its command on: past dot-sourcing (. or @) and past assignments, so that in
// `$x = gci env:`, `$x=gci env:`, `$x =gci env:`, `[string[]]$a = dir env:` and `$a = $b += gc x` the command is
// the word after the last assignment. One pass over the words.
const ASSIGN_TARGET = /^(?:\[[\w.[\], `]*\])*\$(?:\{[^}]*\}|[\w:]+)/;
const ASSIGN_OP = /^(?:[-+*/%]|\?\?)?=/;
function commandWords(words) {
  let i = 0, head = words[0];
  while (i < words.length) {
    if ((head === '.' || head === '@') && i + 1 < words.length) { i += 1; head = words[i]; continue; }
    const target = ASSIGN_TARGET.exec(head);
    if (!target) break;
    let rest = head.slice(target[0].length), j = i + 1;
    if (!rest) { rest = words[j] ?? ''; j += 1; }              // the operator is the next word, or starts it
    const op = ASSIGN_OP.exec(rest);
    if (!op) break;
    rest = rest.slice(op[0].length);
    if (rest) { i = j - 1; head = rest; } else { i = j; head = words[i]; }
  }
  return i < words.length ? [head, ...words.slice(i + 1)] : [];
}

// The files folder itself as a word (not a file in it). One listing or test of it that is the whole command shows
// names only. Anything else can reach every file in it, the sign-in file too, without naming one: a pipe or a loop
// over the listing (gci ~/.doorway | gc, as a POSIX shell's `ls ~/.doorway | xargs cat`), a move into it
// (Set-Location), a drive, a share or a link made of it (net use, subst, New-PSDrive, New-Item -Target).
// A word with a wildcard that could match the folder (.*, ~/.door*) counts only with a command that takes paths to
// folders, a listing or a move: elsewhere it is a pattern for text (Select-String -Pattern '.*').
// icacls and Get-Acl show who may open the folder, nothing of what is in it.
const SHOWS_NAMES = new Set(['get-childitem', 'gci', 'dir', 'ls', 'get-item', 'gi', 'test-path', 'icacls', 'get-acl']);
const WILDCARD = /[*?[]/;
// Not the value of a leave-out, which is never read: Copy-Item -Exclude <folder>, and robocopy's own /XD and /XF,
// which take every word up to the next option (only robocopy's: to another program /XD is a path like any other).
const LEAVE_OUT_OPTION = /^-ex(?:c(?:l(?:u(?:de?)?)?)?)?$/i;
const LEAVE_OUT_RUN = /^\/x[df]$/i;
function folderWords(words, value, wildcardsToo, robocopy) {
  let leaving = false;
  return words.some((w, k) => {
    if (robocopy && LEAVE_OUT_RUN.test(w)) { leaving = true; return false; }
    if (/^[-/]/.test(w)) leaving = false;
    if (leaving || (k > 0 && LEAVE_OUT_OPTION.test(words[k - 1]))) return false;
    const v = normalisePath(value(w));
    return (wildcardsToo || !WILDCARD.test(v)) && isFilesFolderPath(v);
  });
}
function namesFolderItself(words) {
  const program = progName(commandWords(words)[0]);
  return folderWords(words, argValue, SHOWS_NAMES.has(program) || LOCATION_COMMANDS.has(program), program === 'robocopy');
}
const onlyShowsNames = words => SHOWS_NAMES.has(progName(commandWords(words)[0]));

const namesSecretOnDrive = words => words.some(w => { const m = ENV_DRIVE.exec(normalisePath(argValue(w)).toLowerCase()); return m && isSecretVar(m[1]); });

function statementProblem(words, depth) {
  const command = commandWords(words);
  const program = progName(command[0]), args = command.slice(1);
  // A Windows shell started from here (& cmd /c …, Start-Process pwsh -ArgumentList …): its own text.
  const shell = words.findIndex(isWindowsShell);
  if (shell >= 0) {
    const problem = invocationCheck(words.slice(shell), depth);
    if (problem) return problem;
  }
  const wsl = wslProblem(words, depth);
  if (wsl) return wsl;
  // The Env: drive as a word of its own, with nothing or a wildcard after it, whatever runs it (.('gci') env:,
  // & $c env:); moving into it at all; one secret-looking name with any command but one that only sets or tests it.
  for (const w of words) {
    const m = ENV_DRIVE.exec(normalisePath(argValue(w)).toLowerCase());
    if (!m) continue;
    if (m[1] === '' || /[*?[]/.test(m[1]) || LOCATION_COMMANDS.has(program)) return ENV_REASON;
    if (m[1].includes('$')) return DYNAMIC_REASON;                 // Env:$name: a name built while the command runs
    if (isSecretVar(m[1]) && !ENV_WRITE_COMMANDS.has(program)) return SECRET_VAR_REASON;
  }
  if ((program === 'wmic' || program === 'wmic.exe') && args.some(a => /^environment\b/i.test(a))) return ENV_REASON;
  for (const w of words) {
    const problem = fileReason(w);
    if (problem) return problem;
  }
  if (READ_COMMANDS.has(program)) {
    for (const w of patternWords(program, args)) {
      const problem = patternProblem(normalisePath(argValue(w)));
      if (problem) return problem;
    }
  }
  return null;
}

// exact: the text is a PowerShell command as it was written (the PowerShell tool's own command). Text rebuilt from
// words, whose quotes another reader has already taken away (cmd's, a POSIX shell's, PowerShell's own for a shell
// started inside), is not: there the "only set or only tested" exception never counts.
// inner: the text is a part in parentheses of a larger command, never a whole command.
function psCheck(text, depth, exact = false, inner = false) {
  if (depth > MAX_DEPTH) throw new TooDeep();
  const marked = plainMarks(text);
  return psRules(marked, depth, exact, inner) ?? psEngineCheck(marked);
}

function psRules(marked, depth, exact, inner) {
  // A back-tick anywhere ends the exception too: only without one is `lower` the text as it was written.
  const lower = marked.replace(/`\r?\n/g, ' ').replace(/`(.)/g, '$1').toLowerCase();
  const found = textProblem(lower, exact && !marked.includes('`'));
  if (found) return found;
  const { statements, subs } = psStatements(marked);
  let dynamic = /\[\s*scriptblock\s*\]\s*::\s*create\b/.test(lower);
  for (const words of statements) {
    const problem = statementProblem(words, depth);
    if (problem) return problem;
    dynamic ||= DYNAMIC_COMMANDS.has(progName(commandWords(words)[0]));
  }
  for (const sub of subs) {
    const problem = psCheck(sub, depth + 1, false, true);
    if (problem) return problem;
  }
  // A secret-looking name on the Env: drive got this far only with a command that sets or tests it. A function, a
  // filter or an alias in the same command can give that command's name to something that reads.
  if (/function|filter|alias/.test(lower) && statements.some(namesSecretOnDrive)) return DYNAMIC_REASON;
  // A files folder named whole (by any path, its Windows path from WSL's disk too): only as one command that
  // shows names.
  if (statements.some(namesFolderItself) &&
    (inner || marked.includes('|') || statements.length !== 1 || subs.length > 0 || !onlyShowsNames(statements[0]))) return SIGNIN_COMMAND_REASON;
  // A command built while it runs next to wsl: its text would run in WSL's Linux, unread (iex 'wsl …').
  if (dynamic && (/env:|environment::|getenvironmentvariable/.test(lower) || /\bwsl(?:\.exe)?\b/.test(lower) || namesEnvFile(lower.replace(/\\/g, '/')) || namesPrivateKey(lower))) return DYNAMIC_REASON;
  return null;
}

// A statement that starts wsl or wsl.exe (wsl printenv, & wsl.exe -e sh -c '…', Start-Process wsl -ArgumentList
// env): the rest of it runs in WSL's Linux, so it is read by the POSIX rules, one level deeper.
function wslProblem(words, depth) {
  const at = words.findIndex(isWslProgram);
  if (at < 0) return null;
  if (depth + 1 > MAX_DEPTH) throw new TooDeep();
  for (const text of wslTexts(words.slice(at))) {
    const problem = commandProblem(text, undefined, { depth: depth + 1 });
    if (problem) return problem;
  }
  return null;
}

// ---- cmd's words: ^ escapes the next character, "…" quotes, statements split at & | ( ) and newlines.
function cmdStatements(text) {
  const statements = [];
  let words = [], word = null, quote = false;
  const end = () => { if (word !== null) words.push(word); word = null; };
  const endStatement = () => { end(); if (words.length) statements.push(words); words = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') { quote = !quote; word ??= ''; continue; }
    if (quote) { word += c; continue; }
    if (c === '^') { i += 1; if (i < text.length && text[i] !== '\n') word = (word ?? '') + text[i]; continue; }
    if ('&|()\n'.includes(c)) { endStatement(); continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === ',' || c === ';') { end(); continue; }
    word = (word ?? '') + c;
  }
  endStatement();
  return statements;
}

// for /f … in ('command') do …, and in (`command`) with usebackq: the words between the marks are a command like
// any other, so the marks come off its first and last word.
function forCommand(words) {
  const mark = words[0][0];
  if (mark !== "'" && mark !== '`') return words;
  const out = [...words];
  out[0] = out[0].slice(1);
  const last = out.length - 1;
  if (out[last].endsWith(mark)) out[last] = out[last].slice(0, -1);
  return out.filter(Boolean);
}
const CMD_SHOWS_NAMES = new Set(['dir', 'ls', 'icacls']);
const CMD_READ = new Set(['type', 'more', 'copy', 'xcopy', 'robocopy', 'findstr', 'find', 'for', 'move', 'ren', 'rename']);
function cmdCheck(text, depth) {
  if (depth > MAX_DEPTH) throw new TooDeep();
  return cmdRules(text, depth) ?? cmdEngineCheck(text);
}

function cmdRules(text, depth) {
  const lower = plainMarks(text).replace(/\^(.)/g, '$1').toLowerCase();
  for (const re of [PERCENT_VAR, BANG_VAR]) for (const m of lower.matchAll(re)) if (isSecretVar(m[1])) return SECRET_VAR_REASON;
  if (viewsEnvironment(lower.replace(/\\/g, '/'))) return ENV_REASON;                  // reg query HKCU\Environment, wmic environment
  const statements = cmdStatements(plainMarks(text)).map(forCommand).filter(words => words.length);
  for (const words of statements) {
    const first = words[0].replace(/^@+/, '');
    const program = progName(first), args = words.slice(1);
    // set alone prints every variable; set NAME prints every variable whose name starts with NAME. (set -e and
    // the like name no variable: that is a POSIX shell's line, read here because a tool called "cmd" may run either.)
    if (program === 'set') {
      const rest = args.join(' ');
      if (!rest) return ENV_REASON;
      if (!/^\/[ap]\b/i.test(rest) && !rest.includes('=') && !/^[-+]/.test(rest)) return isSecretVar(rest) ? SECRET_VAR_REASON : ENV_REASON;
    }
    const shell = words.findIndex(isWindowsShell);
    if (shell >= 0) {
      const problem = invocationCheck(words.slice(shell), depth);
      if (problem) return problem;
    }
    const wsl = wslProblem(words, depth);
    if (wsl) return wsl;
    for (const w of words) {
      const problem = fileReason(w);
      if (problem) return problem;
    }
    if (CMD_READ.has(program)) {
      for (const w of program === 'findstr' ? patternWords('findstr', args) : args) {
        const problem = patternProblem(normalisePath(w));
        if (problem) return problem;
      }
    }
  }
  // A files folder named whole: only as one dir (or ls: a tool called "cmd" may run a POSIX line) of it.
  if (statements.some(words => folderWords(words, w => w, false, progName(words[0].replace(/^@+/, '')) === 'robocopy')) &&
    (statements.length !== 1 || !CMD_SHOWS_NAMES.has(progName(statements[0][0].replace(/^@+/, ''))))) return SIGNIN_COMMAND_REASON;
  return null;
}

// ---- A Windows shell's own command line: words[0] is powershell, pwsh or cmd (any folder, any case, .exe).
// PowerShell takes -EncodedCommand and every prefix of it (-e, -en, -enc, …) and -ec; -Command and its prefixes;
// a word that is no option starts the command (Windows PowerShell) or names a script (pwsh), read as a command
// either way. Options are written with - or /.
const ENCODED = f => f === 'ec' || 'encodedcommand'.startsWith(f);
const COMMAND = f => 'command'.startsWith(f);
const FILE = f => 'file'.startsWith(f);
const VALUE_OPTIONS = ['executionpolicy', 'windowstyle', 'inputformat', 'outputformat', 'version', 'configurationname', 'workingdirectory',
  'settingsfile', 'psconsolefile', 'custompipename', 'encodedarguments'];
const VALUE_ALIASES = new Set(['ep', 'ex', 'w', 'if', 'of', 'v', 'wd', 'ea', 'config', 'settings']);
const takesValue = f => VALUE_ALIASES.has(f) || (f.length >= 2 && VALUE_OPTIONS.some(o => o.startsWith(f)));
const optionName = w => (/^[-/][A-Za-z]/.test(w) ? w.slice(1).toLowerCase().replace(/:.*$/, '') : null);
// Base64 of UTF-16LE text, as -EncodedCommand takes it.
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const HOLDS_ENCODED = /(^|[\s'",])[-/](ec|e|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)(?=$|[\s'",])/i;
const NAMES_POWERSHELL = /\b(powershell|pwsh)(\.exe)?\b/i;

function encodedCheck(value, depth) {
  const b64 = String(value ?? '');
  if (!BASE64.test(b64) || b64.length % 4 !== 0) return ENCODED_REASON;
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.length % 2 !== 0) return ENCODED_REASON;
  const decoded = bytes.toString('utf16le');
  if (NAMES_POWERSHELL.test(decoded) && HOLDS_ENCODED.test(decoded)) return ENCODED_REASON;     // encoded twice
  return psCheck(decoded, depth + 1) ?? commandProblem(decoded);
}

function invocationCheck(words, depth) {
  if (depth > MAX_DEPTH) throw new TooDeep();
  const name = progName(words[0]);
  if (name.startsWith('cmd')) {
    for (let k = 1; k < words.length; k++) {
      const m = /^(?:\/([ck])(.*)|-([ck]))$/is.exec(words[k]);
      if (m) return cmdCheck([m[2] ?? '', ...words.slice(k + 1)].join(' ').trim(), depth + 1);
      // Git Bash writes cmd's /c as //c so that it is not turned into a path. That text was never read before: only
      // the engine rule reads it (so that no other answer changes), nested shells included.
      const g = /^\/\/([ck])(.*)$/is.exec(words[k]);
      if (g) return slashedCmdEngine([g[2] ?? '', ...words.slice(k + 1)].join(' ').trim(), depth + 1);
    }
    return null;
  }
  // "-c gci env:" handed over as one word (Start-Process -ArgumentList) is several.
  const w = words.flatMap((x, k) => (k > 0 && /^[-/]/.test(x) && /\s/.test(x) ? x.trim().split(/\s+/) : [x]));
  for (let k = 1; k < w.length; k++) {
    const f = optionName(w[k]);
    if (f === null) return w[k] === '-' ? null : psCheck(w.slice(k).join(' '), depth + 1);
    if (ENCODED(f)) return encodedCheck(w[k + 1], depth);
    if (COMMAND(f)) return psCheck(w.slice(k + 1).join(' '), depth + 1);
    if (FILE(f)) return null;                                    // a script file, which the guard cannot read
    if (takesValue(f)) k += 1;
  }
  return null;
}

// ---- Starting the engine: this build's terminal command with mcp (ENGINE_REASON). The rule is run by psCheck and
// cmdCheck after their other rules, so that every place those reach (after & and ., in a pipeline, in a script
// block, in a nested shell, in cmd's /c and /k text, in for and start of cmd) holds it. What counts is
// shell-posix.mjs's (engineRunsAt: the name without folder, ending, dot, space and case; node, bun, npx and the
// like in front; start and Start-Process, which may put the arguments anywhere). On top of that, here:
//  - a literal variable (`$a = 'mcp'`, `$p = 'x.cmd'`, then `@a` or `& $p`) is replaced by what it was given;
//  - Start-Process -ArgumentList @('mcp'): the @( of an array is no group;
//  - `& (Get-Command x.cmd) mcp`: a statement that starts with a parenthesis that names the engine, then mcp;
//  - the cheap exception of the header: Invoke-Expression, [scriptblock]::Create, Set-Alias or New-Alias in a
//    command that names the engine is refused (the engine's name is a word of the text, quotes taken out);
//  - a .NET, COM, WMI or scheduler call that starts a process, in a command that names the engine and mcp.
// What is not seen: a name joined while the command runs ('door' + 'way.cmd'), a file the AI writes and
// runs, an alias made in another command, and anything read from a variable the command does not assign.

// Words a literal variable was given: $a = 'mcp', $a = @('x', 'mcp'), $a += 'mcp'. One pass, a value is at most 512 characters.
const ASSIGNMENT = /\$(\w{1,64})[ \t]*(\+?)=[ \t]*([^;\n|&]{0,512})/g;
function literalVars(marked) {
  const vars = new Map();
  if (!marked.includes('=')) return vars;
  for (const m of marked.matchAll(ASSIGNMENT)) {
    const name = m[1].toLowerCase();
    const words = m[3].replace(/[@(){}'"`]/g, ' ').split(/[\s,]+/).filter(Boolean);
    vars.set(name, m[2] ? [...(vars.get(name) ?? []), ...words] : words);
  }
  return vars;
}
const resolveVars = (words, vars) => (vars.size === 0 ? words : words.flatMap(w => {
  const m = /^[@$]\{?(\w+)\}?$/.exec(w);
  return (m && vars.get(m[1].toLowerCase())) || [w];
}));

// The text with quotes taken out, as words: does it name the engine, does it hold the word mcp.
function engineWords(lower) {
  let engine = false, mcp = false;
  for (const t of lower.replace(/['"]/g, '').split(/[\s/\\;|&(){},=+$@[\]<>]+/)) {
    if (t === 'mcp') mcp = true;
    else if (t && engineName(t)) engine = true;
  }
  return { engine, mcp };
}
const PROCESS_CALLS = /processstartinfo|process\]\s*::\s*start|diagnostics\.process\b|win32_process|invoke-(?:wmi|cim)method|createobject|wscript\.shell|shell\.application|comobject|new-object\s+-com|register-scheduled|schtasks|\baddcommand\b|\baddscript\b/;
const SCRIPTBLOCK_CREATE = /scriptblock\]\s*::\s*create\b|\bcreatescriptblock\b/;

// A statement from its command word on, with literal variables read: does it start the engine?
function engineStatement(words, vars) {
  const command = resolveVars(commandWords(words), vars);
  if (command.length === 0) return false;
  return engineRunsAt(command, 0);
}

// `& (Get-Command x.cmd) mcp`, `& $(gcm x.cmd) mcp`: groups are words of their own here (psStatements(text, false)).
function groupedProgram(statements) {
  for (const words of statements) {
    const s = words[0] === '$' || words[0] === '@' ? 1 : 0;
    if (words[s] !== '(') continue;
    let depth = 0, names = false, k = s;
    for (; k < words.length; k++) {
      if (words[k] === '(') depth += 1;
      else if (words[k] === ')') { depth -= 1; if (depth === 0) break; }
      else if (engineName(words[k])) names = true;
    }
    if (names && words.indexOf('mcp', k + 1) > 0) return true;
  }
  return false;
}

function psEngineCheck(marked) {
  const lower = marked.replace(/`\r?\n/g, ' ').replace(/`(.)/g, '$1').toLowerCase();
  const text = marked.replace(/@\(/g, ' ');
  const { statements } = psStatements(text);
  const vars = literalVars(marked);
  let dynamic = SCRIPTBLOCK_CREATE.test(lower);
  for (const words of statements) {
    if (engineStatement(words, vars)) return ENGINE_REASON;
    dynamic ||= DYNAMIC_COMMANDS.has(progName(commandWords(words)[0]));
  }
  if (groupedProgram(psStatements(text, false).statements)) return ENGINE_REASON;
  const names = engineWords(lower);
  if (!names.engine) return null;
  if (dynamic) return ENGINE_REASON;                           // the cheap exception
  return names.mcp && PROCESS_CALLS.test(lower) ? ENGINE_REASON : null;
}

// cmd: a statement's command past call, for's do, and if's condition (any later word that starts a command).
function cmdEngineStatement(words) {
  const w = words[0].startsWith('@') ? [words[0].replace(/^@+/, ''), ...words.slice(1)] : words;
  const last = w.lastIndexOf('mcp');
  if (last < 0) return false;
  let at = 0, program = progName(w[0]);
  // call, and the do and else that a parenthesis left at the start of a statement (for %i in (1) do x, if a (b) else x).
  while ((program === 'call' || program === 'do' || program === 'else') && at + 1 < w.length) { at += 1; program = progName(w[at]); }
  if (program === 'for') {
    const k = w.findIndex((x, i) => i > at && x.toLowerCase() === 'do');
    if (k < 0) return false;
    at = k + 1;
  } else if (program === 'if') {
    // Any later word that starts a command, but not a file the condition only tests (if exist x.cmd echo mcp).
    const seen = { searched: false };
    for (let k = at + 1; k < last; k++) if (!/^(?:exist|defined)$/i.test(w[k - 1]) && engineRunsAt(w, k, last, seen)) return true;
    return false;
  }
  return engineRunsAt(w, at, last);
}

// The text of a Git Bash `cmd //c`: the engine rule only, with the shells it starts read by their own rules for it.
function slashedCmdEngine(text, depth) {
  const problem = cmdEngineCheck(text);
  if (problem) return problem;
  for (const words of cmdStatements(plainMarks(text)).map(forCommand)) {
    const shell = words.findIndex(isWindowsShell);
    if (shell >= 0 && invocationCheck(words.slice(shell), depth) === ENGINE_REASON) return ENGINE_REASON;
    const at = words.findIndex(isWslProgram);
    if (at >= 0) {
      if (depth + 1 > MAX_DEPTH) throw new TooDeep();
      for (const t of wslTexts(words.slice(at))) if (commandProblem(t, undefined, { depth: depth + 1 }) === ENGINE_REASON) return ENGINE_REASON;
    }
  }
  return null;
}

function cmdEngineCheck(text) {
  for (const words of cmdStatements(plainMarks(text)).map(forCommand)) if (words.length && cmdEngineStatement(words)) return ENGINE_REASON;
  return null;
}

const guarded = fn => {
  try {
    return fn();
  } catch (e) {
    if (e instanceof TooDeep) return TOO_DEEP_REASON;
    throw e;
  }
};

// A PowerShell command (text, at most MAX_COMMAND characters: decide.mjs checks that first): a reason or null.
export function powershellProblem(command) {
  if (typeof command !== 'string') return null;
  return guarded(() => psCheck(command, 0, true));
}

// A cmd command (text): a reason or null. For another server's tool whose name says it is a cmd.
export function cmdProblem(command) {
  if (typeof command !== 'string') return null;
  return guarded(() => cmdCheck(command, 0));
}

// One simple command of another shell whose first word starts a Windows shell, as a list of words. depth: how
// deeply that command is nested already.
export function invocationProblem(words, depth = 0) {
  if (!Array.isArray(words) || !words.length || !isWindowsShell(words[0])) return null;
  return guarded(() => invocationCheck(words.map(String), depth));
}
