// cli-plugin/plugin/lib/firstlook.mjs
// The first-look record: what a new AI tool tells the plugin, so that one try in the real tool answers the questions its
// documentation leaves open (piece COW1). Only in a build whose settings file says first_look (the team's build); in
// any other build every function here returns at once and writes nothing.
//
// What is written, into <this build's files folder>/first-look/ (folder 0700, files 0600, at most MAX_FILES, the
// oldest removed): one file per engine start, and one per kind of hook call (the package, the hook's event and the
// tool's name), written again each time. Names and kinds only: the AI tool's name and version from initialize, whether
// it says it has roots and how many it answered, the names of the environment variables that start with one of
// ENV_PREFIXES, and what kind of folder the engine or hook runs in; for a hook call the tool's name, the names of its
// top-level arguments and of the hook input's own top-level fields. Never a path, an argument's value, a command's
// text, a file's content, or a variable's value. A name is written as it is (cut and with odd characters replaced):
// a tool, an argument or a field that is itself NAMED like a secret would be in the record.
//
// It never makes this build's files folder (a start would then look like a build that already has its files): where
// that folder doesn't exist, nothing is written, and no record is itself the answer "the hook did not run here".
// Every function catches its own errors: the record never changes what the engine or the guard answers.
//
// Only node: built-ins and the constants: the guard hook loads this file.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENV, FILES_SHOWN, FIRST_LOOK, HOST_ID, VERSION, paths as pathsFor } from './constants.mjs';

export const FIRST_LOOK_DIR = 'first-look';
export const MAX_FILES = 50;
export const ENV_PREFIXES = ['CLAUDE_', 'CODEX_', 'COWORK_', 'MCP_'];
const FILE_NAME = /^(engine|hook)-[a-z0-9-]{1,80}\.json$/;
const MAX_NAMES = 100;
const MAX_READ_BYTES = 64 * 1024;
const PLUGIN_DIR = fileURLToPath(new URL('..', import.meta.url));

// A name as it is kept: letters, digits and . _ - / @ + : and spaces, at most 80 characters; anything else is "?".
const name = v => (typeof v === 'string' ? v.slice(0, 80).replace(/[^A-Za-z0-9._\-/@+: ]/g, '?') : null);
// A name that reads as an identifier (an argument, a field, a variable): kept only when it is one, at most 64 long.
const ident = v => (typeof v === 'string' && /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(v) ? v : null);
const names = list => [...new Set(list.map(ident).filter(Boolean))].sort().slice(0, MAX_NAMES);
// A hook event's name (PreToolUse and the like): letters only, at most 40; anything else is "?".
const eventName = v => (typeof v === 'string' && /^[A-Za-z]{1,40}$/.test(v) ? v : typeof v === 'string' ? '?' : null);
const keysOf = v => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : []);

// The names, never the values, of the variables that start with one of ENV_PREFIXES.
export const envNames = (env = process.env) => names(Object.keys(env).filter(k => ENV_PREFIXES.some(p => k.startsWith(p))));

const realOrNull = p => { try { return fs.realpathSync(p); } catch { return null; } };
// What kind of folder dir is: 'plugin' (the plugin's own folder or inside it), 'home', 'project' (the folder the AI
// tool told the engine), or 'other'. The kind only, never the path.
export function folderKind(dir, { home = os.homedir(), project = null, plugin = PLUGIN_DIR } = {}) {
  const at = realOrNull(dir);
  if (!at) return 'other';
  const inside = (base, p) => { const r = path.relative(base, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
  const pluginAt = realOrNull(plugin), homeAt = realOrNull(home), projectAt = project ? realOrNull(project) : null;
  if (pluginAt && inside(pluginAt, at)) return 'plugin';
  if (projectAt && at === projectAt) return 'project';
  if (homeAt && at === homeAt) return 'home';
  return 'other';
}

// The record's folder, made if need be, or null where this build's files folder doesn't exist (or isn't a plain
// folder) or the record's folder can't be trusted (a link, or not a folder).
function recordFolder(p) {
  try {
    const base = fs.lstatSync(p.doorway);
    if (!base.isDirectory()) return null;
  } catch { return null; }
  const dir = path.join(p.doorway, FIRST_LOOK_DIR);
  try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') return null; }
  const st = fs.lstatSync(dir);
  if (!st.isDirectory()) return null;
  if ((st.mode & 0o777) !== 0o700) fs.chmodSync(dir, 0o700);
  return dir;
}

// The record's files, oldest first.
function recordFiles(dir) {
  return fs.readdirSync(dir).filter(f => FILE_NAME.test(f)).map(f => {
    try { const st = fs.lstatSync(path.join(dir, f)); return st.isFile() ? { f, t: st.mtimeMs } : null; } catch { return null; }
  }).filter(Boolean).sort((a, b) => a.t - b.t || (a.f < b.f ? -1 : 1));
}

// Writes one file of the record: a new file beside it, renamed over the old one, so a link of that name is replaced,
// never followed. Then removes the oldest files beyond MAX_FILES.
function write(p, file, value) {
  const dir = recordFolder(p);
  if (!dir) return null;
  const tmp = path.join(dir, `.${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1) + '\n', { mode: 0o600, flag: 'wx' });
  // Where the new file can't take the old one's place (a folder of that name), it is removed, so that failed writes
  // never pile up.
  try { fs.renameSync(tmp, path.join(dir, file)); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  const all = recordFiles(dir);
  for (const old of all.slice(0, Math.max(0, all.length - MAX_FILES))) fs.rmSync(path.join(dir, old.f), { force: true });
  return path.join(dir, file);
}

const stamp = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'z').toLowerCase();

// One engine start. info, from lib/mcp.mjs: client ({ name, version } from initialize), protocol, roots ({ supported,
// asked, answered: a count or null, firstOpens: whether the first one is a folder here, or null }), folder (where the
// engine's folder came from: 'told', 'roots' or 'none'), project (the folder told, only to name the working folder's
// kind; never written), folderVariable (the name of the variable the AI tool names its folder in, HOST's, if any).
// Returns the file written, or null.
export function recordEngine(info = {}, { env = process.env, cwd = process.cwd(), paths = pathsFor(), now = new Date(), enabled = FIRST_LOOK } = {}) {
  if (!enabled) return null;
  try {
    const roots = info.roots || {};
    const count = n => (Number.isInteger(n) && n >= 0 ? Math.min(n, 1000) : null);
    const flag = v => (typeof v === 'boolean' ? v : null);
    const variable = ident(info.folderVariable);
    const told = variable ? env[variable] : undefined;
    let toldOpens = null;
    if (typeof told === 'string' && told) { try { toldOpens = path.isAbsolute(told) && fs.statSync(told).isDirectory(); } catch { toldOpens = false; } }
    const value = {
      kind: 'engine', written: now.toISOString(), package: HOST_ID, build: ENV, version: VERSION, platform: process.platform,
      client: { name: name(info.client?.name), version: name(info.client?.version) },
      protocol: name(info.protocol),
      roots: { supported: flag(roots.supported), asked: flag(roots.asked), answered: count(roots.answered), first_is_a_folder_here: flag(roots.firstOpens) },
      folder: ['told', 'roots', 'none'].includes(info.folder) ? info.folder : null,
      // The Cowork package only: which layout the engine found, how the session's folder was found, and how many folders the app's
      // record names (a count, or null for "not known"). Kinds and counts, never a path.
      ...(info.layout ? { layout: { kind: ['vm', 'host', 'none'].includes(info.layout.layout) ? info.layout.layout : null,
        session_found: ['folder', 'plugin_data'].includes(info.layout.found) ? info.layout.found : null, task_folders: count(info.layout.folders) } } : {}),
      folder_variable: { name: variable, set: toldOpens !== null, is_a_folder_here: toldOpens },
      working_folder: folderKind(cwd, { home: paths.home, project: info.project }),
      variables: envNames(env),
    };
    return write(paths, `engine-${stamp(now)}-${process.pid}.json`, value);
  } catch { return null; }
}

// One hook call, from the hook input as the AI tool sent it (any value). Returns the file written, or null.
export function recordHook(input, { env = process.env, cwd = process.cwd(), paths = pathsFor(), now = new Date(), enabled = FIRST_LOOK } = {}) {
  if (!enabled) return null;
  try {
    const tool = name(input?.tool_name), event = eventName(input?.hook_event_name);
    const value = {
      kind: 'hook', written: now.toISOString(), package: HOST_ID, build: ENV, version: VERSION, platform: process.platform,
      event, tool,
      argument_names: names(keysOf(input?.tool_input)),
      input_fields: names(keysOf(input)),
      files_folder_here: (() => { try { return fs.lstatSync(paths.doorway).isDirectory(); } catch { return false; } })(),
      working_folder: folderKind(cwd, { home: paths.home }),
      variables: envNames(env),
    };
    const kind = crypto.createHash('sha256').update(`${HOST_ID}\n${event}\n${tool}`).digest('hex').slice(0, 16);
    return write(paths, `hook-${kind}.json`, value);
  } catch { return null; }
}

// The record as short lines a person can read and paste: it reads only the record's folder.
export function recordLines({ paths = pathsFor(), enabled = FIRST_LOOK } = {}) {
  if (!enabled) return ['This build keeps no first-look record.'];
  const shown = `${FILES_SHOWN}/${FIRST_LOOK_DIR}`;
  const dir = path.join(paths.doorway, FIRST_LOOK_DIR);
  let files = [];
  try { if (fs.lstatSync(dir).isDirectory()) files = recordFiles(dir); } catch { /* no record yet */ }
  const read = f => {
    try {
      const st = fs.lstatSync(path.join(dir, f));
      if (!st.isFile() || st.size > MAX_READ_BYTES) return null;
      return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch { return null; }
  };
  const records = files.map(x => read(x.f)).filter(r => r && typeof r === 'object').reverse();
  if (!records.length) return [`No first-look record in ${shown} yet. It is written once this build's files folder exists (after the first sign-in) and the AI tool has started Doorway.`];
  const yn = v => (v === true ? 'yes' : v === false ? 'no' : 'unknown');
  const list = v => (Array.isArray(v) && v.length ? v.map(name).join(', ') : 'none');
  const out = [`Doorway first look (${name(ENV)} build ${name(VERSION)}), from ${shown}:`];
  const engines = records.filter(r => r.kind === 'engine'), hooks = records.filter(r => r.kind === 'hook');
  out.push(`Engine starts: ${engines.length}${engines.length > 5 ? ' (the newest 5)' : ''}`);
  for (const r of engines.slice(0, 5)) {
    out.push(`- ${name(r.written)}, ${name(r.package)} package on ${name(r.platform)}: client ${name(r.client?.name) ?? 'unknown'} ${name(r.client?.version) ?? ''}`.trimEnd() +
      `, protocol ${name(r.protocol) ?? 'unknown'}`);
    // A count as a count: the files are read back from disk, so nothing in them is trusted to be what was written.
    const answered = Number.isInteger(r.roots?.answered) ? r.roots.answered : 'unknown';
    out.push(`  roots: supported ${yn(r.roots?.supported)}, asked ${yn(r.roots?.asked)}, answered ${answered}, first is a folder here ${yn(r.roots?.first_is_a_folder_here)}`);
    const v = r.folder_variable || {};
    out.push(`  folder from: ${name(r.folder) ?? 'unknown'}; ${v.name ? `${name(v.name)} set ${yn(v.set)}, a folder here ${yn(v.is_a_folder_here)}` : 'no folder variable'}; working folder: ${name(r.working_folder) ?? 'unknown'}`);
    if (r.layout) out.push(`  layout: ${name(r.layout.kind) ?? 'unknown'}; session folder found by: ${name(r.layout.session_found) ?? 'not found'}; task folders in the app's record: ${Number.isInteger(r.layout.task_folders) ? r.layout.task_folders : 'not known'}`);
    out.push(`  variables: ${list(r.variables)}`);
  }
  out.push(`Hook calls, one line per kind: ${hooks.length}`);
  for (const r of hooks) {
    out.push(`- ${name(r.written)}, ${name(r.package)} package on ${name(r.platform)}: ${name(r.event) ?? 'unknown event'} ${name(r.tool) ?? 'unknown tool'}`);
    out.push(`  arguments: ${list(r.argument_names)}; input fields: ${list(r.input_fields)}`);
    out.push(`  files folder here ${yn(r.files_folder_here)}; working folder: ${name(r.working_folder) ?? 'unknown'}; variables: ${list(r.variables)}`);
  }
  return out;
}
