// cli-plugin/plugin/hooks/adapters/codex.mjs
// Codex's PreToolUse hook input as the normalised calls rules/decide.mjs takes, and the whole answer of the Codex
// guard (guard-codex.mjs prints it). Built from learn.chatgpt.com/docs/hooks and the openai/codex source at 0e8c768
// (codex-rs/hooks/src/events/pre_tool_use.rs, codex-rs/core/src/tools/hook_names.rs), never run in Codex:
// - shell commands: tool_name "Bash", the command in tool_input.command; Codex runs PowerShell on Windows;
// - file changes: tool_name "apply_patch" (a matcher may say Edit or Write; the input still says apply_patch), the
//   patch text in tool_input.command;
// - MCP tools: tool_name mcp__<server>__<tool>, tool_input the call's arguments.
// Codex lets a call through when a hook crashes, times out or prints what it can't read, so codexAnswer never throws:
// any error of its own is a refusal with a reason.

import os from 'node:os';
import { TOOL_PREFIX, paths } from '../../lib/constants.mjs';
import { NOT_PRIVATE, loadWindowsChecks, writeMark } from '../../lib/guardmark.mjs';
import { TOOL_NAMES } from '../../lib/tool-names.mjs';
import { NOTE, decideCall } from '../rules/decide.mjs';
import { inSecretFolder } from '../rules/paths.mjs';
import { normalise as claudeCodeNormalise } from './claude-code.mjs';

// This build's own tools, by their full Codex names, to the short names the engine's marks use.
export const OWN_TOOLS = new Map(TOOL_NAMES.map(name => [`${TOOL_PREFIX}${name}`, name]));

// The most hook input the wrapper reads. A shell command's limit is the rules' own (MAX_COMMAND) and another tool's
// arguments have theirs (MAX_TOOL_TEXT, MAX_TOOL_STRINGS, the adapter's nesting limit), but a patch that adds a file
// is as long as the file, and refusing a long patch would stop ordinary work. So of a patch only the lines that name
// files are read, whatever its length, and the input as a whole is refused only above 8 MB: far more than one model
// answer can hold (a few hundred kilobytes), and small enough to read and split in well under the two seconds of
// processor time the guard may take.
export const MAX_INPUT = 8 * 1024 * 1024;

export const ERROR_REASON = 'The Doorway guard could not check this call, so it is refused.';
export const TOO_BIG_REASON = 'This call is larger than the 8 MB the Doorway guard reads, so it is refused.';
export const PATCH_REASON = 'The Doorway guard could not read the files this change names, so it is refused.';
export const PATCH_FOLDER_REASON = 'This change writes into the SSH folder or Doorway\'s own files folder, where the private key, the sign-in and the guard\'s marks are kept.';
export const OWN_ARGS_REASON = 'The Doorway guard could not read the arguments of this Doorway call, so it is refused.';
export const MARK_REASON = 'The Doorway guard could not leave its mark for this Doorway call, so it is refused.';

const PATCH_TOOLS = new Set(['apply_patch', 'Edit', 'Write']);
// The file lines of Codex's patch format, and the other lines that start with three stars.
const FILE_LINE = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.*)$/;
const OTHER_STAR_LINE = /^\*\*\* (?:Begin Patch|End Patch|End of File)\s*$/;

// Every file a patch names (added, updated, deleted, moved to), or null when it can't be read as a patch: not text,
// no *** Begin Patch or *** End Patch line, a line of three stars that is none of the known ones, an empty name, or no
// file at all. Text before the begin line and after the end line (a heredoc around it) is not read.
export function patchPaths(text) {
  if (typeof text !== 'string') return null;
  const lines = text.split('\n');
  const begin = lines.findIndex(l => l.trim() === '*** Begin Patch');
  if (begin < 0) return null;
  let end = -1;
  for (let i = lines.length - 1; i > begin; i--) if (lines[i].trim() === '*** End Patch') { end = i; break; }
  if (end < 0) return null;
  const found = [];
  for (let i = begin + 1; i < end; i++) {
    const line = lines[i].replace(/\r$/, '');
    // A file line counts with white space in front of it too: whether Codex's own reader takes such a line as the
    // start of a file's part is not confirmed, so the guard reads it as one (a line of a file's text that only looks
    // like one costs at most a refusal). Any other line of three stars must start at the line's first column.
    const trimmed = line.trim();
    if (!trimmed.startsWith('***')) continue;
    const m = FILE_LINE.exec(trimmed);
    if (m) {
      const name = m[1].trim();
      if (!name) return null;
      found.push(name);
    } else if (line.startsWith('***') && !OTHER_STAR_LINE.test(line)) return null;
  }
  return found.length ? found : null;
}

// The normalised calls for one hook input (decide each; one reason refuses the whole call), and for this build's own
// tools the short name and arguments the mark is written for.
export function normaliseCodex(input, platform = process.platform) {
  const tool = typeof input?.tool_name === 'string' ? input.tool_name : '';
  const ti = input?.tool_input;
  if (tool === 'Bash') return { calls: [{ kind: 'shell', shell: platform === 'win32' ? 'powershell' : 'posix', command: ti?.command }] };
  if (PATCH_TOOLS.has(tool)) {
    const found = patchPaths(ti?.command);
    if (!found) return { calls: [{ kind: 'refuse', reason: PATCH_REASON }] };
    if (found.some(inSecretFolder)) return { calls: [{ kind: 'refuse', reason: PATCH_FOLDER_REASON }] };
    return { calls: found.map(path => ({ kind: 'file', path })) };
  }
  if (OWN_TOOLS.has(tool)) {
    const args = ti === undefined || ti === null ? {} : ti;
    if (typeof args !== 'object' || Array.isArray(args)) return { calls: [{ kind: 'refuse', reason: OWN_ARGS_REASON }] };
    return { calls: [{ kind: 'own' }], own: { tool: OWN_TOOLS.get(tool), args } };
  }
  // Another server's tool: as Claude Code's adapter reads one (every string with the nearest argument name above it,
  // and its nesting limit), so decide.mjs applies design rule 18 the same way. Codex's names have no plugin part, and
  // this build's own were taken above, so that adapter only sees other servers' tools here.
  // On Windows that adapter also says so (windows: true), and the command is read by PowerShell's and cmd's rules too.
  if (tool.startsWith('mcp__')) return { calls: [claudeCodeNormalise({ tool_name: tool, tool_input: ti }, platform)] };
  return { calls: [{ kind: 'unknown' }] };
}

// The rules' reasons are shared with Claude Code's guard and some name Claude ("so Claude may not open or change it"):
// here the AI tool is Codex. The one place the Codex guard's words are set; the rules and their sentences stay as they are.
export const codexReason = reason => String(reason).replace(/\bClaude(?: Code)?\b/g, 'Codex');

// The closing note of every refusal here is the shared one's first sentence only: its second gives rsync advice, and in
// Codex the deploy goes through Doorway's tools, so the AI never runs rsync there. The shared NOTE stays as it is.
export const CODEX_NOTE = NOTE.slice(0, NOTE.indexOf('. ') + 1);

// Codex's documented refusal: JSON on stdout with exit status 0 (learn.chatgpt.com/docs/hooks, PreToolUse).
export const denyOutput = reason => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `${codexReason(reason)} ${CODEX_NOTE}` } });

// Before codexAnswer, on Windows, for an input that names one of this build's own tools: loads the checks of the marks
// folder (guardmark-windows.mjs), which codexAnswer, being synchronous, can't load itself. Loaded only then, so that a
// shell command or another server's tool costs nothing extra. Never throws: if the load fails, or the name is hidden
// from this test of the text, the mark is not written and the call is refused with a sentence.
export async function prepareMark(raw, { platform = process.platform } = {}) {
  try {
    if (platform === 'win32' && typeof raw === 'string' && raw.includes(TOOL_PREFIX)) await loadWindowsChecks();
  } catch { /* writeMark refuses without them */ }
}

// What the guard prints for one raw hook input: '' to let the call go on, or the refusal. Never throws.
// home and platform only for tests; now: the mark's time. markPlatform and windows only for tests too: which system's
// way of trusting the marks folder is used (platform is the shell's system), and a stand-in for the Windows checks.
export function codexAnswer(raw, { home = os.homedir(), platform = process.platform, now = Date.now(), markPlatform, windows } = {}) {
  try {
    if (typeof raw !== 'string' || raw.length > MAX_INPUT) return denyOutput(TOO_BIG_REASON);
    let input;
    try { input = JSON.parse(raw); } catch { return denyOutput(ERROR_REASON); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return denyOutput(ERROR_REASON);
    const { calls, own } = normaliseCodex(input, platform);
    for (const call of calls) {
      const reason = decideCall(call);
      if (reason) return denyOutput(reason);
    }
    if (own) {
      try {
        writeMark({ p: paths(home), tool: own.tool, args: own.args, cwd: input.cwd, now, platform: markPlatform, windows });
      } catch (e) {
        const said = String(e?.message || '');
        if (said === 'nested too deeply' || said === 'not JSON') return denyOutput(OWN_ARGS_REASON);
        // The marks folder can't be trusted (a link, open to others) or checked (Windows' checks did not load): say which.
        if (said === NOT_PRIVATE || e?.markSentence === true) return denyOutput(`${MARK_REASON} ${said.replace(/^Nothing was done: /, '')}`);
        return denyOutput(MARK_REASON);
      }
    }
    return '';
  } catch {
    return denyOutput(ERROR_REASON);
  }
}
