// cli-plugin/plugin/hooks/rules/decide.mjs
// The guard's decision on a normalised call, whichever AI tool sent it (an adapter in ../adapters/ makes the
// call from that tool's hook input). It returns a reason to deny the call, or null. The kinds:
//   { kind: 'file', path }                       a file read or change
//   { kind: 'notebook', path }                   a notebook change
//   { kind: 'search', path, glob }               a search over files
//   { kind: 'shell', shell: 'posix' | 'powershell', command }
//   { kind: 'own' }                              one of this build's own tools, which never return values
//   { kind: 'tool', name, strings, keys, windows? } another tool's call: its name (server and tool, without the AI
//                                                tool's own prefix), every string in its arguments, and for each
//                                                the nearest key above it, lower-cased ('' when none); windows: true
//                                                when the hook runs on Windows (the adapter sets it, never the rules)
//   { kind: 'refuse', reason }                   a call the adapter could not read safely (nested too deep)
//   { kind: 'unknown' }                          not understood: no reason, as before

import { FILE_REASON, NOTEBOOK_REASON, SEARCH_REASON, TOOL_REASON, argumentIsSecretPath, isSecretPath, namesEnvFile, namesPrivateKey, patternProblem, searchProblem, searchesSecret, wordIsSecretPath } from './paths.mjs';
import { SIGNIN_FILE_REASON, SIGNIN_TOOL_REASON, argumentIsSignInPath, isSignInPath, wordIsSignInPath } from './paths.mjs';
import { commandProblem, commandText } from './shell-posix.mjs';
import { cmdProblem, powershellProblem } from './shell-powershell.mjs';
import { segmentProblem as signInSegmentProblem } from './store-linux.mjs';

export const NOTE = 'Doorway blocked this action. Add keys in the dashboard.';
export const PLATFORM_REASON = 'This action targets private platform files or services. Use the app’s own status and logs or contact support.';
export const refusalText = reason => reason === PLATFORM_REASON ? reason : `${reason} ${NOTE}`;

// Match the reserved service namespace, not project names or questions about hosting.
// This catches direct references. File permissions and server authorization apply
// independently, including when a client never runs this hook.
const protectedRoot = /(?:^|[\s"'\x60:=<>|;&(])\/(?:etc(?:\/systemd\/system|\/sudoers\.d)?|(?:usr\/)?lib\/systemd\/system|var\/lib|opt|run|usr\/local\/(?:libexec|sbin))\/(?:doorway|kottoncloud)(?=[/@.\s"'\x60,*?;|&)-]|$)/i;
// A simple is-active check is part of existing app support. Match inspection
// of a named service or its journal, without searching unrelated shell lines.
const unitTool = /(?:^|[\s"'\x60/])systemctl\b/i;
const unitAction = /\b(?:cat|show|edit|status|list-dependencies)\b/i;
const serviceLog = /(?:^|[\s"'\x60/])journalctl\b/i;
const platformUnit = /(?:^|[\s="'\x60])(?:doorway|kottoncloud)[@-][a-z0-9_*?.@-]+/i;
function platformPath(value) {
  if (typeof value !== 'string' || !value.includes('/')) return false;
  return protectedRoot.test(value.replace(/\/{2,}/g, '/').replace(/(?:\/\.)+\//g, '/'));
}

function platformCommand(text) {
  // A supported privilege-checked operation without arguments is distinct from
  // reading the executable. This exception never applies to a file tool.
  const files = text.replace(/(?:^|[\s"'])sudo(?:[ \t]+-n)?[ \t]+\/usr\/local\/sbin\/(?:doorway|kottoncloud)-[a-z0-9-]+(?=[ \t]*["';&|\n]|[ \t]*$)/gi, ' ');
  return platformPath(files) || (platformUnit.test(text) &&
    text.split(/[;&|\n]/).some(part => {
      // Match only arguments of the service command. A connection alias can carry
      // the same prefix but says nothing about which service was requested.
      const journal = serviceLog.exec(part);
      if (journal && platformUnit.test(part.slice(journal.index + journal[0].length))) return true;
      const tool = unitTool.exec(part);
      if (!tool) return false;
      const args = part.slice(tool.index + tool[0].length);
      return unitAction.test(args) && platformUnit.test(args);
    }));
}
export const TOO_MUCH_REASON = 'This tool call\'s arguments are longer than the Doorway guard reads.';
// Another server's arguments, all strings together: a document a connector writes can be long, so the limit is
// higher than a command's, and still small enough to check in well under two seconds.
export const MAX_TOOL_TEXT = 200_000;
export const MAX_TOOL_STRINGS = 10_000;

// Which other servers' strings are read as commands and paths. A tool "may run commands" when a word of its name
// is one of COMMAND_TOOL_WORDS (the name split at every character that is not a letter or digit and at camelCase
// borders: runCommand is run + command); then every string is read as a command and as paths. Otherwise a string
// under a key of COMMAND_KEYS is read so, and a string under a key of PATH_KEYS is read as paths and patterns only
// (a web address that ends in /env is no command); keys compare whole, lower-cased, without _ and -. Every other
// string (a body, a title, a message) is refused only when it is one path to a secret file. This does not catch a
// tool that takes commands under an argument name the lists do not know and whose own name has none of the words.
export const COMMAND_TOOL_WORDS = new Set(['terminal', 'shell', 'bash', 'zsh', 'sh', 'pwsh', 'powershell', 'cmd', 'exec', 'execute', 'command',
  'commands', 'run', 'spawn', 'process', 'subprocess', 'ssh', 'tmux', 'console', 'repl', 'script', 'scripts', 'pty', 'tty', 'eval', 'wsl']);
export const COMMAND_KEYS = new Set(['command', 'commands', 'cmd', 'cmdline', 'commandline', 'script', 'shell', 'code', 'exec', 'args',
  'argv', 'arguments', 'input', 'stdin', 'keys']);
export const PATH_KEYS = new Set(['path', 'paths', 'file', 'files', 'filename', 'filenames', 'filepath', 'filepaths', 'uri', 'url',
  'dir', 'directory', 'cwd', 'folder', 'source', 'src', 'target', 'dest', 'destination', 'pattern', 'glob', 'include']);

export const nameWords = name => String(name || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
export const mayRunCommands = name => nameWords(name).some(w => COMMAND_TOOL_WORDS.has(w));
const plainKey = key => String(key || '').toLowerCase().replace(/[_-]/g, '');
export const isCommandKey = key => COMMAND_KEYS.has(plainKey(key));
export const isPathKey = key => PATH_KEYS.has(plainKey(key));

// Text that names a secret file as a word of its own, whatever punctuation stands around it.
const namesSecretFile = s => namesEnvFile(s) || namesPrivateKey(s);

// Another server's tool: every string that is one path to a secret file refuses the call; the strings that may be
// paths (above) are also read word by word as paths and as wildcard patterns, and the ones that may be commands
// whole as shell commands too.
function toolProblem({ name, strings = [], keys = [], windows }) {
  if (strings.some(argumentIsSecretPath)) return TOOL_REASON;
  if (strings.length > MAX_TOOL_STRINGS || strings.reduce((n, s) => n + s.length, 0) > MAX_TOOL_TEXT) return TOO_MUCH_REASON;
  const signIn = signInToolProblem({ name, strings, keys });
  if (signIn) return signIn;
  const all = mayRunCommands(name);
  const commands = strings.filter((s, i) => all || isCommandKey(keys[i]));
  const paths = strings.filter((s, i) => all || isCommandKey(keys[i]) || isPathKey(keys[i]));
  if (paths.some(platformPath) || commands.some(platformCommand)) return PLATFORM_REASON;
  if (paths.some(s => namesSecretFile(s) || s.split(/\s+/).some(w => wordIsSecretPath(w) || patternProblem(w)))) return TOOL_REASON;
  const readers = windowsReaders({ name, windows });
  for (const s of commands) {
    for (const read of readers) {
      const problem = read(s);
      if (problem) return problem;
    }
    const problem = commandProblem(s, undefined, { max: MAX_TOOL_TEXT });
    if (problem) return problem;
  }
  return null;
}

// The Windows shells' rules a tool's command gets before the POSIX rules. On Windows (the adapter says so:
// windows: true) a command for another server's tool runs in a Windows shell whatever the tool is called, so it is
// read by PowerShell's rules and cmd's rules, and one reason refuses it. Elsewhere only a tool named for one of
// them gets its rules, as before.
function windowsReaders({ name, windows }) {
  if (windows === true) return [powershellProblem, cmdProblem];
  return isPowerShellTool(name) ? [powershellProblem] : isCmdTool(name) ? [cmdProblem] : [];
}

// A tool that is a PowerShell (a word of its name is powershell or pwsh; PowerShell in camelCase is power, shell):
// its commands get the PowerShell rules first, then the POSIX rules, as the PowerShell tool's do. A tool that is
// a cmd (a word of its name is cmd) gets cmd's rules first in the same way.
export const isPowerShellTool = name => nameWords(name).some((w, i, all) => w === 'powershell' || w === 'pwsh' || (w === 'power' && all[i + 1] === 'shell'));
export const isCmdTool = name => nameWords(name).includes('cmd');

export function decideCall(call) {
  if (['file', 'notebook', 'search'].includes(call?.kind) &&
      (platformPath(call.path) || (call.kind === 'search' && platformPath(call.glob)))) return PLATFORM_REASON;
  switch (call?.kind) {
    case 'file': return isSecretPath(call.path) ? FILE_REASON : isSignInPath(call.path) ? SIGNIN_FILE_REASON : null;
    case 'notebook': return isSecretPath(call.path) ? NOTEBOOK_REASON : isSignInPath(call.path) ? SIGNIN_FILE_REASON : null;
    case 'search': return [call.path, call.glob].some(searchesSecret) ? SEARCH_REASON : searchProblem(call.path, call.glob);
    case 'shell': {
      const { text, reason } = commandText(call.command);
      if (reason) return reason;
      if (text === null) return null;
      if (platformCommand(text)) return PLATFORM_REASON;
      if (call.shell === 'powershell') return powershellProblem(text) ?? commandProblem(text);
      return commandProblem(text);
    }
    case 'own': return null;
    case 'tool': return toolProblem(call);
    case 'refuse': return call.reason || TOO_MUCH_REASON;
    default: return null;
  }
}

// The sign-in file in another server's call: a string that is one path to it, or, in a string that may be paths
// or a command (as above), a word that is a path to it. A command string is also read whole by commandProblem,
// whose store-linux.mjs rules see quoted and folder-wide forms.
function signInToolProblem({ name, strings, keys }) {
  if (strings.some(argumentIsSignInPath)) return SIGNIN_TOOL_REASON;
  const all = mayRunCommands(name);
  const read = strings.filter((s, i) => all || isCommandKey(keys[i]) || isPathKey(keys[i]));
  if (read.some(s => s.split(/\s+/).some(wordIsSignInPath))) return SIGNIN_TOOL_REASON;
  // A command given as a list of words (argv: ["tar", "czf", "-", "~/.doorway"]) reads the folder whole too.
  const words = strings.filter((s, i) => all || isCommandKey(keys[i]));
  return words.length > 1 ? signInSegmentProblem(words.join(' ')) : null;
}
