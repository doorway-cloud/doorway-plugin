// cli-plugin/plugin/hooks/rules/shell-posix.mjs
// Everything that reads a POSIX shell command: splitting it into simple commands, looking inside quotes,
// stripping wrappers, the command an ssh call runs on the server, and the rules for printing environment
// variables. The secret-file rules come from paths.mjs and the sign-in stores' rules from stores.mjs.
// Every check here takes time in proportion to the command's length (no pattern may take more), and a command
// longer than MAX_COMMAND characters is refused before any of them runs.

import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLUGIN_NAME, TERMINAL_COMMAND } from '../../lib/constants.mjs';
import { COMMAND_ENV_REASON, COMMAND_KEY_REASON, namesEnvFile, namesPrivateKey, patternMatches, patternProblem } from './paths.mjs';
import { STORES, storeCommandProblem, storeSegmentProblem } from './stores.mjs';
import { invocationProblem, isWindowsShell, namesRegistryEnvironment } from './shell-powershell.mjs';

export const ENV_REASON = 'This command prints environment variables.';
export const PROC_ENV_REASON = 'This command prints a process\'s environment variables.';
export const SECRET_VAR_REASON = 'This command prints an environment variable whose name looks like a key, a token or a password.';
export const ENGINE_REASON = 'This command runs Doorway\'s own engine from the shell, which would skip the owner\'s say on each Doorway tool call.';
export const TOO_LONG_REASON = 'This command is longer than the 20,000 characters the Doorway guard reads.';
export const NOT_TEXT_REASON = 'The Doorway guard could not read this command, which is not text.';
export const TOO_DEEP_REASON = 'This command nests commands more deeply than the Doorway guard checks.';
export const MAX_COMMAND = 20000;
export const MAX_DEPTH = 8;

class TooDeep extends Error {}

const INTERPRETERS = '(?:node|nodejs|deno|bun|python[\\d.]*|pypy3?|ruby|perl|php|lua|osascript)';
// An interpreter given code on its command line: -e, -E, -c, -p, -r, also within other flags (perl -le, -ne).
const INLINE_CODE = new RegExp(`^(\\S*\\/)?(?:${INTERPRETERS}\\b.*\\s(-[A-Za-z]*[eEcpr]|--eval|--print|eval)\\b|${INTERPRETERS}\\b.*<<<|[gmn]?awk\\b)`);
// A here-string of a secret-looking variable: cat <<< "$X_TOKEN".
const HERE_STRING = /<<<\s*["']?\$\{?!?([A-Za-z_]\w*|!)/g;
// Code that prints the whole environment: process.env, os.environ (or environ imported alone), Ruby's ENV, Perl's
// %ENV, awk's ENVIRON, Deno.env.toObject(), Bun.env and import.meta.env, each not followed by one name.
const DUMPS_ENV = new RegExp([
  String.raw`\bprocess\.env\b(?!\s*(\.|\[|\?\.))`,
  String.raw`\.environ\b(?!\s*(\.get|\[))`,                 // os.environ, o.environ, __import__('os').environ
  String.raw`(?<![\w.$])environ\b(?!\s*(\.get\b|\[))`,
  String.raw`\bENV\.to_h\b`,
  String.raw`(?<![\w$.{])ENV\b(?!\s*(\[|\{|=|\.fetch\b|\.key\?|\.has_key\?|\.include\?))`,
  String.raw`%ENV\b`,
  String.raw`\bENVIRON\b(?!\s*\[)`,
  String.raw`\bDeno\.env\.toObject\b`,
  String.raw`\b(Bun|import\.meta)\.env\b(?!\s*(\.|\[))`,
].join('|'));
// One variable read by name in code: process.env.X, process.env["X"], os.environ["X"], os.environ.get("X"),
// getenv("X"), ENV["X"], ENV.fetch("X"), $ENV{X}, ENVIRON["X"], Deno.env.get("X"), Bun.env.X, import.meta.env.X.
const CODE_VAR = /\bprocess\.env\s*(?:\?\.|\.)\s*([A-Za-z_]\w*)|\bprocess\.env\s*\[\s*['"`]?([A-Za-z_]\w*)|\bos\.environ\s*(?:\.get\s*\(|\[)\s*['"]?([A-Za-z_]\w*)|\bgetenv\s*\(\s*['"]?([A-Za-z_]\w*)|(?<![\w$])ENV\s*(?:\[|\.fetch\s*\()\s*['"]?([A-Za-z_]\w*)|\$ENV\s*\{\s*['"]?([A-Za-z_]\w*)|\bENVIRON\s*\[\s*['"]?([A-Za-z_]\w*)|\bDeno\.env\.get\s*\(\s*['"]?([A-Za-z_]\w*)|\b(?:Bun|import\.meta)\.env\.([A-Za-z_]\w*)/g;
// A variable whose name looks like a key: KEY, TOKEN, SECRET, PASSW, CREDENTIAL or AUTH (not AUTHOR) in any case.
// ${!X} (a variable named by another) counts too. SSH_AUTH_SOCK is the agent's socket path, not a secret.
const SECRET_VAR = /KEY|TOKEN|SECRET|PASSW|CREDENTIAL|AUTH(?!OR)/i;
export const isSecretVar = name => name === '!' || (SECRET_VAR.test(name) && name.toUpperCase() !== 'SSH_AUTH_SOCK');
const codeNamesSecretVar = text => [...text.matchAll(CODE_VAR)].some(m => m.slice(1).some(n => n && isSecretVar(n)));

// This build's own engine: its terminal command (in bin/, and on the terminal's PATH after setup) and its lib/.
const PLUGIN_ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const OWN_LIB = [PLUGIN_ROOT, PLUGIN_ROOT.startsWith(os.homedir() + path.sep) ? '~' + PLUGIN_ROOT.slice(os.homedir().length) : null,
  PLUGIN_ROOT.startsWith(os.homedir() + path.sep) ? '$HOME' + PLUGIN_ROOT.slice(os.homedir().length) : null]
  .filter(Boolean).map(p => `${p.replace(/\\/g, '/').toLowerCase()}/lib/`);

// Split a shell command into simple commands at ; & | and newlines outside
// quotes, and also look inside quoted strings (ssh host 'printenv', bash -c "env").
export function split(command) {
  const parts = [];
  let cur = '', quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"') cur += command[++i] ?? '';
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (c === '\\') { cur += command[++i] ?? ''; continue; }
    if (';&|\n'.includes(c)) { if (cur.trim()) parts.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

export function segments(command) {
  const quoted = [...command.matchAll(/'([^']*)'|"((?:[^"\\]|\\.)*)"/g)].map(m => m[1] ?? m[2]);
  return [command, ...quoted].flatMap(split);
}

// Wrappers that run the command after them, with their options (nice -n 5, timeout 10s, watch -n 1), NAME=value
// words, and env with its own options (-u NAME, -C dir and -P path take a value). With no command left, env
// prints the environment (env -u FOO, env FOO=1, /usr/bin/env, env --null), so it stays "env". One pass over the
// words: a wrapper, an option or an assignment is stripped only when a word follows it.
const WRAPPERS = new Set(['sudo', 'doas', 'exec', 'command', 'builtin', 'nohup', 'time', 'xargs', 'nice', 'ionice', 'xcrun', 'arch',
  'caffeinate', 'stdbuf', 'chronic', 'unbuffer', 'timeout', 'gtimeout', 'eval', 'watch']);
const WRAPPER_OPTION = /^(-[-\w]*|\d+(\.\d+)?[smhd]?)(=\S*)?$/;
export function stripWrappers(s) {
  const w = s.replace(/^[({!\s]+/, '').replace(/[)}\s]+$/, '').split(/\s+/);
  let i = 0;
  while (i + 1 < w.length || /^(\S*\/)?env$/.test(w[i] ?? '')) {
    const name = w[i].replace(/^\S*\//, '');
    if (name === 'env') {
      let j = i + 1;
      while (j < w.length) {
        if (w[j] === '--') { j += 1; break; }
        if (/^-[uCP]$|^--(unset|chdir)$/.test(w[j])) { j += 2; continue; }
        if (w[j].startsWith('-') || /^[A-Za-z_]\w*=/.test(w[j])) { j += 1; continue; }
        break;
      }
      if (j >= w.length) return 'env';
      i = j;
      continue;
    }
    if (WRAPPERS.has(name)) {
      i += 1;
      while (i + 1 < w.length && WRAPPER_OPTION.test(w[i])) i += 1;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i])) { i += 1; continue; }
    break;
  }
  return w.slice(i).join(' ');
}

// ssh [options] host [command...]: the words after the host run on the VM, so they get the same checks.
// ssh.exe, and ssh with any folder in front (/usr/bin/ssh, C:/Windows/System32/OpenSSH/ssh.exe), is ssh.
const SSH_OPTION_WITH_VALUE = new Set('BbcDEeFIiJLlmOoPpQRSWw');
export function remoteCommand(s) {
  const words = s.split(/\s+/);
  if (!/^(.*[/\\])?ssh(\.exe)?$/i.test(words[0])) return null;
  let i = 1;
  const options = () => {               // ssh takes options before the host and again right after it
    while (i < words.length && words[i].startsWith('-')) {
      if (words[i] === '--') { i += 1; return; }
      const flags = words[i].slice(1);
      i += 1;
      const at = [...flags].findIndex(f => SSH_OPTION_WITH_VALUE.has(f));
      if (at === flags.length - 1) i += 1; // the value is the next word (-F file); -Ffile carries its own
    }
  };
  options();
  i += 1;                                // the host
  options();
  return i < words.length ? words.slice(i).join(' ') : null;
}

// ps with BSD options that show each process's environment (ps e, ps eww, ps auxe) or macOS's -E.
function psShowsEnv(s) {
  const w = s.split(/\s+/);
  if (!/^(\S*\/)?ps$/.test(w[0])) return false;
  return (/^[A-Za-z]+$/.test(w[1] || '') && w[1].includes('e')) || w.slice(1).some(x => /^-[A-Za-z]*E[A-Za-z]*$/.test(x));
}

// One simple command, wrappers stripped, that prints environment variables.
export function envPrintProblem(s) {
  if (/^(\S*\/)?printenv\b/.test(s)) return ENV_REASON;
  if (/^(\S*\/)?env\s*$/.test(s) || /^env\s+-[0-9A-Za-z]*\s*$/.test(s)) return ENV_REASON;
  if (/^(export|declare|typeset)\s+-[A-Za-z]*[px][A-Za-z]*\s*$/.test(s) || /^(export|set|declare|typeset)\s*$/.test(s)) return ENV_REASON;
  if (psShowsEnv(s)) return ENV_REASON;
  if (INLINE_CODE.test(s) && DUMPS_ENV.test(s)) return ENV_REASON;
  const declared = /^(declare|typeset|export)\s+-[A-Za-z]*p[A-Za-z]*\s+(.+)$/.exec(s);
  if (declared && declared[2].split(/\s+/).some(isSecretVar)) return SECRET_VAR_REASON;
  if (INLINE_CODE.test(s) && codeNamesSecretVar(s)) return SECRET_VAR_REASON;
  return null;
}

// The command a nested shell runs, from one simple command with wrappers stripped: sh -c 'X' (and bash, zsh,
// dash, ksh, su, runuser), cmd /c X.
const SHELLS = /^(\S*\/)?(sh|bash|zsh|dash|ksh|mksh|ash|fish|su|runuser)(\.exe)?$/i;
function nestedShellCommand(s) {
  const w = s.split(/\s+/);
  if (SHELLS.test(w[0])) {
    const k = w.findIndex((x, i) => i > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(x));
    return k > 0 && k + 1 < w.length ? w.slice(k + 1).join(' ') : null;
  }
  if (/^(\S*\/)?cmd(\.exe)?$/i.test(w[0])) {
    const k = w.findIndex(x => /^\/[ck]$/i.test(x));
    return k > 0 && k + 1 < w.length ? w.slice(k + 1).join(' ') : null;
  }
  return null;
}

function segmentProblem(seg, stores, depth = 0) {
  if (depth > MAX_DEPTH) throw new TooDeep();
  const s = stripWrappers(seg);
  const store = storeSegmentProblem(s, stores);
  if (store) return store;
  const env = envPrintProblem(s);
  if (env) return env;
  const remote = depth < 3 ? remoteCommand(s) : null;
  for (const part of remote ? split(remote) : []) {
    const problem = segmentProblem(part, stores, depth + 1);
    if (problem) return problem;
  }
  const nested = nestedShellCommand(s);
  for (const part of nested ? split(nested) : []) {
    const problem = segmentProblem(part, stores, depth + 1);
    if (problem) return problem;
  }
  return null;
}

// ---- The words of a command as the shell reads them. scan() returns each simple command as a list of words,
// and the text of every $( ), backtick and <( ) inside it. A word has its value (quotes and escapes gone,
// $'…' decoded, an expansion such as $X or $(…) as nothing), a pattern (the same, with a quoted wildcard
// escaped and each expansion as *), whether it is a pattern at all (an unquoted * ? [ { or an expansion), and
// the names of the variables it expands.
const ANSI = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };

// The end of a $( or <( group that starts at i (the index after the opening parenthesis).
function groupEnd(text, i) {
  let depth = 1, j = i;
  while (j < text.length) {
    const c = text[j];
    if (c === '\\') { j += 2; continue; }
    if (c === "'") { const k = text.indexOf("'", j + 1); j = k < 0 ? text.length : k + 1; continue; }
    if (c === '(') depth += 1;
    else if (c === ')' && --depth === 0) return j;
    j += 1;
  }
  return text.length;
}

export function scan(text) {
  const commands = [], nested = [], lastBrace = text.lastIndexOf('}');
  let words = [], word = null, quote = null, i = 0;
  const start = () => { word ??= { value: '', pattern: '', glob: false, vars: [] }; };
  const end = () => { if (word) words.push(word); word = null; };
  const endCommand = () => { end(); if (words.length) commands.push(words); words = []; };
  const lit = (c, quoted) => { start(); word.value += c; word.pattern += quoted && '*?[]{}\\'.includes(c) ? `\\${c}` : c; };
  const expansion = name => { start(); word.pattern += '*'; word.glob = true; if (name) word.vars.push(name); };
  // $… and `…` at i, inside double quotes or not; returns the index after it.
  const dollar = () => {
    if (text[i] === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== '`') j += text[j] === '\\' ? 2 : 1;
      nested.push(text.slice(i + 1, j));
      expansion(null);
      return j + 1;
    }
    const c = text[i + 1];
    if (c === '(') { const j = groupEnd(text, i + 2); nested.push(text.slice(i + 2, j)); expansion(null); return j + 1; }
    if (c === '{') {
      const j = i + 2 > lastBrace ? -1 : text.indexOf('}', i + 2), inner = text.slice(i + 2, j < 0 ? text.length : j);
      expansion(inner.startsWith('!') ? '!' : (/^#?([A-Za-z_]\w*)/.exec(inner) || [])[1]);
      return j < 0 ? text.length : j + 1;
    }
    if (c === "'" && quote === null) {                      // $'…': ANSI-C quoting, with \x2e-style escapes decoded
      let j = i + 2;
      start();
      while (j < text.length && text[j] !== "'") {
        if (text[j] !== '\\') { lit(text[j], true); j += 1; continue; }
        const e = text[j + 1] ?? '', hex = /^x([0-9a-fA-F]{1,2})/.exec(text.slice(j + 1, j + 4)), oct = /^[0-7]{1,3}/.exec(text.slice(j + 1, j + 4));
        const uni = /^[uU]([0-9a-fA-F]{1,8})/.exec(text.slice(j + 1, j + 11));
        if (hex) { lit(String.fromCharCode(parseInt(hex[1], 16)), true); j += 2 + hex[0].length - 1; }
        else if (uni) { const cp = parseInt(uni[1], 16); lit(cp <= 0x10ffff ? String.fromCodePoint(cp) : '', true); j += 1 + uni[0].length; }
        else if (oct) { lit(String.fromCharCode(parseInt(oct[0], 8)), true); j += 1 + oct[0].length; }
        else { lit(ANSI[e] ?? `\\${e}`, true); j += 2; }
      }
      return j + 1;
    }
    const name = /^([A-Za-z_]\w*|\d|[@*#?$!-])/.exec(text.slice(i + 1, i + 200));
    if (name) { expansion(/^[A-Za-z_]/.test(name[1]) ? name[1] : null); return i + 1 + name[1].length; }
    lit('$', quote !== null);
    return i + 1;
  };
  while (i < text.length) {
    const c = text[i];
    if (quote === "'") { if (c === "'") quote = null; else lit(c, true); i += 1; continue; }
    if (quote === '"') {
      if (c === '"') { quote = null; i += 1; continue; }
      if (c === '\\' && '"\\$`\n'.includes(text[i + 1] ?? '')) { lit(text[i + 1], true); i += 2; continue; }
      if (c === '$' || c === '`') { i = dollar(); continue; }
      lit(c, true); i += 1; continue;
    }
    if (c === "'" || c === '"') { start(); quote = c; i += 1; continue; }
    if (c === '\\') { if (text[i + 1] !== '\n' && i + 1 < text.length) lit(text[i + 1], true); i += 2; continue; }
    if (c === '$' || c === '`') { i = dollar(); continue; }
    if ((c === '<' || c === '>') && text[i + 1] === '(') { end(); const j = groupEnd(text, i + 2); nested.push(text.slice(i + 2, j)); i = j + 1; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { end(); i += 1; continue; }
    if (';&|\n'.includes(c)) { endCommand(); i += 1; continue; }
    if ('()<>'.includes(c)) { end(); i += 1; continue; }
    lit(c, false);
    if ('*?[{'.includes(c)) word.glob = true;
    i += 1;
  }
  endCommand();
  return { commands, nested };
}

const progName = w => (w ?? '').replace(/^.*[/\\]/, '').toLowerCase();
const WORD_WRAPPERS = new Set(['sudo', 'doas', 'exec', 'command', 'builtin', 'nohup', 'time', 'xargs', 'nice', 'ionice', 'xcrun', 'arch',
  'caffeinate', 'stdbuf', 'chronic', 'unbuffer', 'timeout', 'gtimeout']);
// The index of the word that is the command run, past wrappers, their options, NAME=value words and env's own.
function commandStart(values) {
  let i = 0;
  while (i < values.length) {
    const w = values[i], name = progName(w);
    if (w === '{' || w === '!' || /^[A-Za-z_]\w*=/.test(w)) { i += 1; continue; }
    if (name === 'env') {
      i += 1;
      while (i < values.length && (values[i].startsWith('-') || /^[A-Za-z_]\w*=/.test(values[i]))) i += /^-[uCP]$|^--(unset|chdir)$/.test(values[i]) ? 2 : 1;
      continue;
    }
    if (!WORD_WRAPPERS.has(name)) break;
    i += 1;
    while (i < values.length && /^(-[-\w]*|\d+(\.\d+)?[smhd]?)(=\S*)?$/.test(values[i])) i += 1;
  }
  return i;
}

// ---- wsl and wsl.exe, which Windows programs (PowerShell, cmd) and WSL's own shell can start: the rest of the
// command runs in WSL's Linux. Its own options come first: -d/--distribution, --distribution-id, -u/--user, --cd and
// --shell-type take a value, -e/--exec and -- end them; any other option (--system, or one of wsl's own commands
// such as --status) is read past, so the words after it are read as a command too, which costs nothing when they
// are none. Options compare in any letter case. The words after them are the command, as values (quotes gone).
const WSL_VALUE_OPTIONS = new Set(['-d', '--distribution', '--distribution-id', '-u', '--user', '--cd', '--shell-type']);
// A distribution's own launcher, which Windows installs next to wsl.exe (ubuntu.exe, ubuntu2404.exe, debian.exe,
// kali.exe and the like): `<launcher> run <command>` and `<launcher> -c <command>` run the command in that Linux.
const baseName = w => String(w ?? '').replace(/^.*[/\\]/, '').toLowerCase();
const isDistroLauncher = w => /^(?:ubuntu[\d.]*|debian|kali|opensuse[\w.-]*|sles[\w.-]*|fedora[\w.-]*|almalinux[\w.-]*|oraclelinux[\w.-]*|archlinux)(?:\.exe)?$/.test(baseName(w));
export const isWslProgram = w => /^wsl(\.exe)?$/.test(baseName(w)) || isDistroLauncher(w);
export function wslCommand(values) {
  if (!Array.isArray(values) || !isWslProgram(values[0])) return null;
  if (isDistroLauncher(values[0])) {
    // Only as the launcher's first word: `docker run ubuntu bash -c …` names an image, not a launcher.
    return /^(?:run|-c)$/i.test(String(values[1] ?? '')) && values.length > 2 ? values.slice(2).map(String) : null;
  }
  let k = 1;
  while (k < values.length) {
    const o = String(values[k]).toLowerCase();
    if (o === '-e' || o === '--exec' || o === '--') { k += 1; break; }
    if (WSL_VALUE_OPTIONS.has(o)) { k += 2; continue; }
    if (o.startsWith('-')) { k += 1; continue; }
    break;
  }
  return k < values.length ? values.slice(k).map(String) : null;
}
// The command text(s) for those values: wsl hands its words to the shell joined with spaces (without -e), and runs
// them as they are with -e, so both readings are checked: the words joined, and each word with a space or a mark
// the shell reads put back in single quotes. Wildcards stay unquoted: the shell in WSL expands them.
const SH_SPECIAL = /[\s'"`$;&|<>()\\]/;
const shQuote = v => (SH_SPECIAL.test(v) ? `'${v.replace(/'/g, "'\\''")}'` : v);
export function wslTexts(values) {
  const rest = wslCommand(values);
  if (!rest) return [];
  const joined = rest.join(' '), quoted = rest.map(shQuote).join(' ');
  return joined === quoted ? [joined] : [joined, quoted];
}

// Texts one simple command hands to a shell of its own: eval X, watch X, sh -c X, ssh host X, cmd /c X, wsl X, and
// the command after find's -exec.
function commandArguments(words, depth = 0) {
  if (depth > MAX_DEPTH) throw new TooDeep();
  const values = words.map(w => w.value), at = commandStart(values), v = values.slice(at), name = progName(v[0]);
  const out = [];
  if (name === 'eval') out.push(v.slice(1).join(' '));
  if (name === 'watch') { let k = 1; while (k < v.length && /^(-[-\w]*|\d+(\.\d+)?)$/.test(v[k])) k += 1; out.push(v.slice(k).join(' ')); }
  if (SHELLS.test(v[0] || '')) { const k = v.findIndex((x, i) => i > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(x)); if (k > 0 && k + 1 < v.length) out.push(v[k + 1]); }
  if (/^cmd(\.exe)?$/i.test(name)) { const k = v.findIndex(x => /^\/[ck]$/i.test(x)); if (k > 0) out.push(v.slice(k + 1).join(' ')); }
  if (/^ssh(\.exe)?$/i.test(name)) { const r = remoteCommand(v.join(' ')); if (r) out.push(r); }
  if (isWslProgram(v[0])) out.push(...wslTexts(v));
  if (name === 'script') { let k = 1; while (k < v.length && v[k].startsWith('-')) k += 1; if (k + 1 < v.length) out.push(v.slice(k + 1).join(' ')); }
  if (name === 'osascript') for (const m of v.join(' ').matchAll(/do shell script\s+"((?:[^"\\]|\\.)*)"/g)) out.push(m[1].replace(/\\(.)/g, '$1'));
  const exec = v.findIndex(x => /^-(exec|execdir|ok|okdir)$/.test(x));
  if (exec > 0) out.push(...commandArguments(words.slice(at + exec + 1), depth + 1));
  return out.filter(Boolean);
}

// Every simple command of a command, of the texts it hands to other shells and of its substitutions, as words;
// those texts themselves; and the simple commands that start a Windows shell (powershell, pwsh, cmd), from that
// word on, as values.
function parseAll(command, depth = 0) {
  const commands = [], texts = [], windows = [];
  const visit = (text, depth) => {
    if (depth > MAX_DEPTH) throw new TooDeep();
    const { commands: found, nested } = scan(text);
    for (const words of found) {
      commands.push(words);
      const values = words.map(w => w.value), at = commandStart(values);
      if (isWindowsShell(values[at])) windows.push(values.slice(at));
      for (const inner of commandArguments(words)) { texts.push(inner); visit(inner, depth + 1); }
    }
    for (const inner of nested) { texts.push(inner); visit(inner, depth + 1); }
  };
  visit(command, depth);
  return { commands, texts, windows };
}

// Options whose quoted value is a file-name pattern the program itself matches (find -name '.e?v').
const PATTERN_OPTION = /^(-i?name|-i?path|-i?wholename|--include|-g|--i?glob)$/;
const PATTERN_OPTION_VALUE = /^(--include|--i?glob)=(.+)$/;
const LEAVE_OUT = /^--exclude(-from)?$/;

// find's -name P that only prunes: P, maybe with other -name alternatives in the same \( … \), then -prune, then
// -o or the end (find . \( -name '.?*' \) -prune -o …, the search doorway_inspect hands out). With anything else
// after -prune (-exec cat {} +), the pattern also selects files, so it is checked.
function onlyPrunes(values, k) {
  let j = k + 1;
  while (j < values.length) {
    if (values[j] === '-o' || values[j] === '-or') { j += 1; continue; }
    if (PATTERN_OPTION.test(values[j])) { j += 2; continue; }
    break;
  }
  if (values[j] === ')') j += 1;
  return values[j] === '-prune' && (j + 1 >= values.length || values[j + 1] === '-o' || values[j + 1] === '-or');
}

function wordsProblem(commands) {
  for (const words of commands) {
    const values = words.map(w => w.value), at = commandStart(values), name = progName(values[at]);
    for (let k = 0; k < words.length; k++) {
      const w = words[k];
      if (k > 0 && LEAVE_OUT.test(values[k - 1])) continue;            // a sync's own leave-out
      const patterns = [];
      if (w.glob) patterns.push(w.pattern);
      if (k > 0 && PATTERN_OPTION.test(values[k - 1]) && !(name === 'find' && onlyPrunes(values, k))) patterns.push(w.value);
      const opt = PATTERN_OPTION_VALUE.exec(w.value);
      if (opt) patterns.push(opt[2]);
      for (const p of patterns) {
        if (/^\/proc\//.test(p) && patternMatches(p.split('/').pop(), { samples: ['environ'] })) return PROC_ENV_REASON;
        const problem = patternProblem(p);
        if (problem) return problem;
      }
    }
    if (['echo', 'printf', 'print'].includes(name) && words.slice(at + 1).some(w => w.vars.some(isSecretVar))) return SECRET_VAR_REASON;
    if (name === 'launchctl' && values[at + 1] === 'getenv' && values.slice(at + 2).some(isSecretVar)) return SECRET_VAR_REASON;
    if (name === 'launchctl' && values[at + 1] === 'export') return ENV_REASON;
    // wslvar (WSL's utilities) prints one variable of the Windows side.
    if (name === 'wslvar' && values.slice(at + 1).some(isSecretVar)) return SECRET_VAR_REASON;
    if (engineRuns(values.slice(at))) return ENGINE_REASON;
  }
  return null;
}

// ---- This build's terminal command (or its launcher in bin/) run with mcp. One place for the POSIX rules and for
// PowerShell's and cmd's (shell-powershell.mjs imports engineRunsAt, engineName and engineSearches from here): the
// endings a launcher may have and the programs that run another program are listed once.
//  - The name: without its folder (either slash), a trailing dot or space of the name (Windows drops them), a
//    trailing ::$DATA, one ending of ENGINE_ENDINGS, in any letter case; or its 8.3 short name (DOORWA~1) when the
//    command is longer than eight letters.
//  - Runners (ENGINE_RUNNERS): node, bun, deno [run], npx, `npm|pnpm|yarn exec|dlx|x` and the like, with their own
//    options, with or without .exe or .cmd. Wrappers (ENGINE_WRAPPERS: winpty, conhost) take options and then run the
//    next program, which may be a runner in turn.
//  - Searchers (ENGINE_SEARCHERS): programs that start another program whose place among their own options a text
//    guard cannot tell (start "title" /b prog args, wt -d dir prog args, Start-Process -ArgumentList first): any
//    word that is the build's command together with a word mcp anywhere in the same simple command counts.
const NODE_VALUE_OPTION = /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions)$/;
export const ENGINE_ENDINGS = /\.(?:cmd|bat|exe|com|ps1|vbs|vbe|js|jse|wsf|wsh|msc|mjs|cjs)$/;
export const ENGINE_RUNNERS = new Set(['node', 'nodejs', 'bun', 'deno', 'npx', 'pnpx', 'bunx', 'tsx', 'ts-node']);
export const ENGINE_PACKAGE_RUNNERS = new Map([['npm', ['exec', 'x']], ['pnpm', ['exec', 'dlx']], ['yarn', ['exec', 'dlx']]]);
export const ENGINE_WRAPPERS = new Set(['winpty', 'conhost']);
// cmd by the variable that holds it: %ComSpec% in cmd and Git Bash, $env:ComSpec in PowerShell.
const COMSPEC = new Set(['%comspec%', '$env:comspec']);
export const ENGINE_SEARCHERS = new Set(['start', 'start-process', 'saps', 'wt', 'wmic', 'schtasks', 'forfiles', 'runas', 'pcalua', 'explorer',
  'cscript', 'wscript', 'mshta']);
const COMMAND_NAME = TERMINAL_COMMAND.toLowerCase().replace(/[. ]+$/, '');
const SHORT_NAME = COMMAND_NAME.replace(/\./g, '').length > 8 ? new RegExp(`^${COMMAND_NAME.replace(/\./g, '').slice(0, 6).replace(/[^a-z0-9_-]/g, '\\$&')}~\\d+$`) : null;
// A word's name as Windows and a POSIX shell run it: no folder, no trailing dot or space, no ending, lower case.
const programOf = w => progName(w).replace(/::\$data$/, '').replace(/[. ]+$/, '').replace(ENGINE_ENDINGS, '');
// The word is this build's terminal command (or its launcher, or its short name).
export const engineName = w => {
  const n = programOf(w);
  return n === COMMAND_NAME || (SHORT_NAME !== null && SHORT_NAME.test(n));
};
// The words of a simple command (as values) that start a program the guard cannot follow through its own options:
// some word is the build's command and some word is mcp.
export function engineSearches(v, from = 0) {
  if (!ENGINE_SEARCHERS.has(programOf(v[from]))) return false;
  let engine = false, mcp = false;
  for (let k = from + 1; k < v.length; k++) {
    const w = v[k];
    for (const x of /\s/.test(w) ? w.split(/\s+/) : [w]) {
      if (x === 'mcp') mcp = true;
      else if (engineName(x)) engine = true;
    }
  }
  return engine && mcp;
}
// Does the simple command v, read from index `at`, start this build's engine? lastMcp: the index of the last word
// that is mcp in v (so that a list of words is read once, however many starting points are tried). seen: one object
// for all the starting points a caller tries in the same command (cmd's if), so that a searcher is asked once: it
// reads every word that follows, so what the first one answers no later one can change.
export function engineRunsAt(v, at, lastMcp = v.lastIndexOf('mcp'), seen = null) {
  // No word mcp after `at`: only a searcher can still start the engine, when its arguments came as one string
  // (Start-Process node -ArgumentList "C:\p\bin\x mcp"), which engineSearches reads word by word.
  if (lastMcp <= at) return at < v.length && ENGINE_SEARCHERS.has(programOf(v[at])) && engineSearches(v, at);
  let i = at;
  for (let layer = 0; layer < 6 && i < v.length; layer++) {
    const first = programOf(v[i]);
    if (COMSPEC.has(first)) {
      i += 1;
      while (i < v.length && /^(?:\/{1,2}[a-z]|-[a-z])/i.test(v[i]) && !/\s/.test(v[i])) i += 1;         // /d /s /c (Git Bash: //c)
      if (i < v.length && /\s/.test(v[i])) return engineRunsAt([...v[i].split(/\s+/).filter(Boolean), ...v.slice(i + 1)], 0);
      continue;
    }
    if (ENGINE_WRAPPERS.has(first)) {
      i += 1;
      while (i < v.length && v[i].startsWith('-')) i += 1;
      continue;
    }
    if (ENGINE_SEARCHERS.has(first)) {
      if (seen?.searched) return false;
      if (seen) seen.searched = true;
      return engineSearches(v, i);
    }
    if (ENGINE_RUNNERS.has(first) || (ENGINE_PACKAGE_RUNNERS.get(first)?.includes(v[i + 1]))) {
      i += ENGINE_PACKAGE_RUNNERS.has(first) ? 2 : 1;
      if (first === 'deno' && v[i] === 'run') i += 1;
      while (i < v.length && v[i].startsWith('-')) i += NODE_VALUE_OPTION.test(v[i]) ? 2 : 1;
    }
    break;
  }
  return i < lastMcp && engineName(v[i]);
}
const engineRuns = v => engineRunsAt(v, 0);

// The pre-rename plugin cache uses the terminal command as its name and may still be installed.
const CACHE_NAMES = [...new Set([PLUGIN_NAME.toLowerCase(), TERMINAL_COMMAND.toLowerCase()])];
// Code run with node, bun or deno that loads this build's own lib/ folder (its sign-in and API code).
function loadsOwnLib(command) {
  const text = command.replace(/\\/g, '/').toLowerCase();
  if (!/\b(node|nodejs|bun|deno|npx|tsx)\b/.test(text)) return false;
  if (OWN_LIB.some(p => text.includes(p)) || /\$\{?claude_plugin_root\}?\/lib\//.test(text)) return true;
  return text.split(/[\s'"`]+/).some(t => {
    const lib = t.lastIndexOf('/lib/'), plugins = t.indexOf('/plugins/');
    return plugins >= 0 && lib > plugins && CACHE_NAMES.some(name => t.slice(plugins, lib).includes(name));
  });
}

// A process's environment under /proc: /proc/<pid>/environ in any spelling, or cd /proc/… then environ.
function procProblem(command) {
  if (/\/proc\/[^/\n]*\/environ\b/.test(command)) return PROC_ENV_REASON;
  for (const m of command.matchAll(/\/proc\/[^\s'"]*/g)) if (m[0].includes('environ')) return PROC_ENV_REASON;
  if (/\b(cd|pushd)\s+['"]?\/proc\//.test(command) && /\benviron\b/.test(command)) return PROC_ENV_REASON;
  return null;
}

// Code in a heredoc (python3 <<'EOF' … EOF) or fed on standard input to an interpreter that prints the whole
// environment or one secret-looking variable.
const HEREDOC = /<<-?\s*(['"]?)([A-Za-z_]\w*)\1/;
const NAMES_INTERPRETER = new RegExp(`(^|[\\s/;&|(])${INTERPRETERS}\\b|\\b[gmn]?awk\\b`);
const STDIN_CODE = new RegExp(`^(\\S*\\/)?${INTERPRETERS}(\\s+-)?$`);
function codeProblem(command, segs) {
  const lines = command.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = HEREDOC.exec(lines[i]);
    if (!m || lines[i].includes('<<<') || !NAMES_INTERPRETER.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && lines[j].trim() !== m[2]) j += 1;
    const body = lines.slice(i + 1, j).join('\n');
    if (DUMPS_ENV.test(body)) return ENV_REASON;
    if (codeNamesSecretVar(body)) return SECRET_VAR_REASON;
    i = j;
  }
  // python3, python3 -, node … with no script: the code comes from standard input, somewhere in this command.
  const stdin = segs.some(s => STDIN_CODE.test(stripWrappers(s)));
  if (stdin && DUMPS_ENV.test(command)) return ENV_REASON;
  if (stdin && codeNamesSecretVar(command)) return SECRET_VAR_REASON;
  return null;
}

// A command as text: a list of texts is joined with spaces (a tool that sends ["bash", "-lc", "…"]); anything
// else that is not text is refused. No command at all is nothing to check.
export function commandText(command, max = MAX_COMMAND) {
  if (command === undefined || command === null) return { text: null };
  if (Array.isArray(command) && command.every(c => typeof c === 'string')) command = command.join(' ');
  if (typeof command !== 'string') return { reason: NOT_TEXT_REASON };
  if (command.length > max) return { reason: TOO_LONG_REASON };
  return { text: command };
}

// The command as Windows paths read it: \ as /, ::$DATA dropped, a trailing dot of a name dropped (.env. is .env).
const windowsText = c => c.replace(/\\/g, '/').replace(/::\$DATA/gi, '').replace(/\.+(?=$|[\s'"|;&)<>}/])/g, '');
// A sync's own --exclude '.env*' names a dot-env file only to leave it out.
const scrub = c => c.replace(/--exclude(?:-from)?(?:=|\s+)(?:'[^']*'|"[^"]*"|\S+)/g, ' ');

// max: the longest command read; another server's argument (a document, say) may be longer than a command.
// depth: how deeply this command is nested already, when another shell's rules hand it over (wsl inside PowerShell).
export function commandProblem(command, stores = STORES, { max = MAX_COMMAND, depth = 0 } = {}) {
  const { text, reason } = commandText(command, max);
  if (reason) return reason;
  if (text === null) return null;
  try {
    if (depth > MAX_DEPTH) throw new TooDeep();
    return checks(text, stores, depth);
  } catch (e) {
    if (e instanceof TooDeep) return TOO_DEEP_REASON;
    throw e;
  }
}

function checks(command, stores, depth = 0) {
  // The checks main had, in main's order, so what they refused keeps its reason.
  const scrubbed = scrub(command);
  if (namesEnvFile(scrubbed)) return COMMAND_ENV_REASON;
  if (namesPrivateKey(command)) return COMMAND_KEY_REASON;
  const store = storeCommandProblem(command, stores);
  if (store) return store;
  const proc = procProblem(command);
  if (proc) return proc;
  const { commands, texts, windows } = parseAll(command, depth);
  const win = windowsText(command);
  // The Windows registry's environment keys, which a Windows program started from here can print (reg.exe query).
  if (namesRegistryEnvironment(win.toLowerCase())) return ENV_REASON;
  const segs = [...new Set([...segments(command), ...texts.flatMap(segments), ...segments(win)])];
  for (const seg of segs) {
    const problem = segmentProblem(seg, stores);
    if (problem) return problem;
  }
  // The same names once quotes, escapes and $'…' are gone, and as Windows reads paths.
  const plain = windowsText(commands.map(words => words.map(w => w.value).join(' ')).join('\n'));
  for (const v of [win, plain]) {
    if (namesEnvFile(scrub(v))) return COMMAND_ENV_REASON;
    if (namesPrivateKey(v)) return COMMAND_KEY_REASON;
  }
  const words = wordsProblem(commands);
  if (words) return words;
  if ([...command.matchAll(HERE_STRING)].some(m => isSecretVar(m[1]))) return SECRET_VAR_REASON;
  if (loadsOwnLib(command)) return ENGINE_REASON;
  const code = codeProblem(command, segs);
  if (code) return code;
  // A Windows shell this command starts (from WSL or Git Bash): the rest of that simple command by its own rules.
  for (const words of windows) {
    const problem = invocationProblem(words, depth + 1);
    if (problem) return problem;
  }
  return null;
}
