// cli-plugin/plugin/hooks/adapters/claude-code.mjs
// Claude Code's PreToolUse hook input (tool_name, tool_input) as the normalised call rules/decide.mjs takes.

import { TOOL_PREFIX } from '../../lib/constants.mjs';
import { TOOL_NAMES } from '../../lib/tool-names.mjs';

// This build's own tools, by their full names: the prefix alone would also match a user's or a project's MCP
// server named to look like it (plugin_<plugin>_doorway), and a tool name this server never registers. The names
// come from tool-names.mjs, which the server's tool list is built on; the hook never loads the server's code.
export const OWN_TOOLS = new Set(TOOL_NAMES.map(name => `${TOOL_PREFIX}${name}`));

const FILE_TOOLS = ['Read', 'Edit', 'Write', 'MultiEdit'];
const SHELLS = { Bash: 'posix', PowerShell: 'powershell', Monitor: 'posix' };
// How deep another server's arguments may nest; deeper ones are refused rather than walked (a list nested
// 20,000 deep would exhaust the stack).
export const MAX_NESTING = 64;
export const TOO_DEEP_REASON = 'This tool call\'s arguments are nested more deeply than the Doorway guard reads.';

class TooDeep extends Error {}

// Every string in another tool's arguments, with the nearest object key above it (a list's strings get the list's
// key; a string at the top gets ''), lower-cased.
function stringsIn(value, out = { strings: [], keys: [] }, key = '', depth = 0) {
  if (depth > MAX_NESTING) throw new TooDeep();
  if (typeof value === 'string') { out.strings.push(value); out.keys.push(key); }
  else if (Array.isArray(value)) value.forEach(v => stringsIn(v, out, key, depth + 1));
  else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => stringsIn(v, out, k.toLowerCase(), depth + 1));
  return out;
}

// platform: the system the hook runs on, a process.platform id (a test passes another). On Windows another server's
// command runs in a Windows shell whatever the tool is called, so its call says so (windows: true); elsewhere the
// call is as it always was.
export function normalise(input, platform = process.platform) {
  const tool = String(input?.tool_name || '');
  const ti = input?.tool_input || {};
  if (FILE_TOOLS.includes(tool)) return { kind: 'file', path: ti.file_path };
  if (tool === 'NotebookEdit') return { kind: 'notebook', path: ti.notebook_path };
  if (tool === 'Grep') return { kind: 'search', path: ti.path, glob: ti.glob };
  if (Object.hasOwn(SHELLS, tool)) return { kind: 'shell', shell: SHELLS[tool], command: ti.command };
  if (tool.startsWith('mcp__')) {
    if (OWN_TOOLS.has(tool)) return { kind: 'own' };
    try {
      // The tool's name without Claude Code's mcp__ prefix (server and tool), for the rules on which tools may run commands.
      return { kind: 'tool', name: tool.slice('mcp__'.length), ...stringsIn(ti), ...(platform === 'win32' ? { windows: true } : {}) };
    } catch (e) {
      if (e instanceof TooDeep) return { kind: 'refuse', reason: TOO_DEEP_REASON };
      throw e;
    }
  }
  return { kind: 'unknown' };
}
