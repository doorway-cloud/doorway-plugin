// cli-plugin/plugin/hooks/adapters/claude-code.mjs
// Claude Code's PreToolUse hook input (tool_name, tool_input) as the normalised call rules/decide.mjs takes.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_ID, MCP_SERVER_ID, TOOL_PREFIX } from '../../lib/constants.mjs';
import { TOOL_NAMES } from '../../lib/tool-names.mjs';

// This build's own tools, by their full names: the prefix alone would also match a user's or a project's MCP
// server named to look like it (plugin_<plugin>_doorway), and a tool name this server never registers. The names
// come from tool-names.mjs, which the server's tool list is built on; the hook never loads the server's code.
export const OWN_TOOLS = new Set(TOOL_NAMES.map(name => `${TOOL_PREFIX}${name}`));

// This build's own tools that keep Claude Code's own question before each call: the hook allows every other own tool
// without a question (ownToolAllowed below). doorway_create_app starts something that costs money, and Claude Code
// asks before it in every mode anyway (its alwaysAsk mark, tools/create.mjs). doorway_sync copies the project to the
// server: a redeploy never calls doorway_create_app, so this is its one question, which the owner can answer with
// "don't ask again". To change the choice, change this one line.
export const STILL_ASKS = Object.freeze(['doorway_create_app', 'doorway_sync']);
const ALLOWED_OWN_TOOLS = new Set(TOOL_NAMES.filter(name => !STILL_ASKS.includes(name)).map(name => `${TOOL_PREFIX}${name}`));
export const ALLOW_REASON = `Doorway's guard allows this build's own tools without a question, except ${STILL_ASKS.join(' and ')} ` +
  '(a doorway_sync call that only waits for a running copy is allowed).';
// doorway_sync's call that only waits for a copy already running (tools/sync.mjs answers a call with job before it
// looks at anything else): a string job, and no other argument than wait_seconds. Any other doorway_sync call asks.
const SYNC = `${TOOL_PREFIX}doorway_sync`;
const WAIT_ONLY_KEYS = ['job', 'wait_seconds'];
const waitsOnly = ti => !!ti && typeof ti === 'object' && !Array.isArray(ti) && typeof ti.job === 'string' &&
  Object.keys(ti).every(k => WAIT_ONLY_KEYS.includes(k));

// The call's server, from Claude Code's mcp_server field ({name, source}): 'own' when it is this build's server
// (source "plugin" and the name MCP_SERVER_ID), 'other' when the field is there and is anything else (another name,
// another source, or not an object), 'unknown' when there is no field (an older Claude Code) or this build knows no
// identity for its AI tool (serverId null). serverId: only tests give it.
export function serverOf(input, serverId = MCP_SERVER_ID) {
  if (typeof serverId !== 'string' || !input || typeof input !== 'object' || input.mcp_server === undefined) return 'unknown';
  const s = input.mcp_server;
  const plain = s !== null && typeof s === 'object' && !Array.isArray(s);
  return plain && s.source === 'plugin' && s.name === serverId ? 'own' : 'other';
}

// True only for a call of one of this build's own tools by its exact full name, from this build's own server
// (serverOf 'own': a missing or other mcp_server never allows, so a server that took our tools' names gets Claude
// Code's question, and so does every call if a later Claude Code drops or renames the field), outside STILL_ASKS (or a doorway_sync
// call that only waits, above), in the Claude Code package (hostId: the package's AI tool; a test passes another).
// Never for a file, shell or search call, another server's tool, or a name that only looks like ours. The hook asks
// this only after the rules found no problem.
export function ownToolAllowed(input, hostId = HOST_ID, serverId = MCP_SERVER_ID) {
  if (hostId !== 'claude-code') return false;
  const tool = input?.tool_name;
  if (typeof tool !== 'string') return false;
  if (serverOf(input, serverId) !== 'own') return false;
  if (ALLOWED_OWN_TOOLS.has(tool)) return true;
  return tool === SYNC && waitsOnly(input?.tool_input);
}

// This plugin's own folder (plugin/, the folder the hook runs from: two above this file, as lib/project.mjs finds
// PLUGIN_DIR), with links resolved; null when it can't be told. Never from an environment variable or the hook input.
export function pluginRoot() {
  try { return fs.realpathSync(fileURLToPath(new URL('../../', import.meta.url))); } catch { return null; }
}
export const READ_ALLOW_REASON = 'Doorway\'s guard allows reading this plugin\'s own files without a question.';

// True only for a Read call (never Edit, Write, MultiEdit, NotebookEdit, Grep or a shell) of a file whose real path,
// links resolved, lies inside this plugin's own folder (root: only tests give it), in the Claude Code package. A path
// that is not absolute, does not exist or can't be resolved, or that leaves the folder through .. or a link, gets
// false. The hook asks this only after the rules found no problem, so a secret-looking name inside stays denied.
export function pluginReadAllowed(input, hostId = HOST_ID, root = pluginRoot()) {
  if (hostId !== 'claude-code' || input?.tool_name !== 'Read' || typeof root !== 'string' || !path.isAbsolute(root)) return false;
  const file = input?.tool_input?.file_path;
  if (typeof file !== 'string' || !file || !path.isAbsolute(file)) return false;
  let real;
  try { real = fs.realpathSync(file); } catch { return false; }
  const rel = path.relative(root, real);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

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
// call is as it always was. A call with one of our tools' names from another server (serverOf 'other') is that
// server's tool, and its arguments are walked like any other's; without the field (an older Claude Code) a call with
// our name stays own, so our tools are not refused, and ownToolAllowed still gives it no allow.
export function normalise(input, platform = process.platform, serverId = MCP_SERVER_ID) {
  const tool = String(input?.tool_name || '');
  const ti = input?.tool_input || {};
  if (FILE_TOOLS.includes(tool)) return { kind: 'file', path: ti.file_path };
  if (tool === 'NotebookEdit') return { kind: 'notebook', path: ti.notebook_path };
  if (tool === 'Grep') return { kind: 'search', path: ti.path, glob: ti.glob };
  if (Object.hasOwn(SHELLS, tool)) return { kind: 'shell', shell: SHELLS[tool], command: ti.command };
  if (tool.startsWith('mcp__')) {
    if (OWN_TOOLS.has(tool) && serverOf(input, serverId) !== 'other') return { kind: 'own' };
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
