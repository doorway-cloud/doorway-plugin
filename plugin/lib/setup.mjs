// cli-plugin/plugin/lib/setup.mjs
// `doorway setup`: put this plugin's own doorway command on the terminal's PATH, after asking.
//
// Claude Code puts a plugin's bin/ folder on the PATH of Claude's Bash tool only, never on the person's own
// terminal (code.claude.com/docs/en/plugins/components, "Executables"). So the terminal gets a symbolic link,
// named TERMINAL_COMMAND, in a folder that is already on its PATH and that the person can write without sudo.
// Nothing is added to PATH and no shell file is touched. The link points into the installed plugin, whose folder
// changes with every update: `doorway setup` again, or the plugin's MCP server at the start of a session,
// points a link this command made at the current copy. A file it didn't make is never replaced.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ENV, MARKETPLACE, PLUGIN_NAME, TERMINAL_COMMAND } from './constants.mjs';
import { HOST } from './host/index.mjs';
import { PLATFORM } from './platform/index.mjs';

export const PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
export const PLUGIN_BIN = path.join(PLUGIN_ROOT, 'bin', TERMINAL_COMMAND);

// Folders this system's terminal usually has on PATH, in the order tried (PLATFORM.setup). Only those on PATH and
// writable are used.
export function candidateDirs(home = os.homedir()) {
  return PLATFORM.setup.candidateDirs(home);
}

const writable = dir => { try { fs.accessSync(dir, fs.constants.W_OK); return fs.statSync(dir).isDirectory(); } catch { return false; } };

// A copy of this plugin that the AI tool installed, not a checkout: where it keeps one is its own (host/).
export function inPluginCache(bin, { marketplace = MARKETPLACE, plugin = PLUGIN_NAME, command = TERMINAL_COMMAND } = {}) {
  return HOST.inPluginCache(bin, { marketplace, plugin, command });
}

// A link this command made: it points at bin/<terminal command> in Claude Code's plugin cache for this marketplace, and that
// copy, if it is still there, is of this environment. The copy may be gone after an update.
export function ourLink(file, { marketplace = MARKETPLACE, plugin = PLUGIN_NAME, command = TERMINAL_COMMAND, env = ENV } = {}) {
  let target;
  try { if (!fs.lstatSync(file).isSymbolicLink()) return false; target = fs.readlinkSync(file); } catch { return false; }
  // A Claude marketplace rename can leave an existing CLI link pointing to
  // the old cache. Recognize it only for repair, never as a new setup source.
  const legacy = env === 'production' && marketplace === 'doorway' && plugin === 'kottoncloud' &&
    command === 'doorway' && HOST.id === 'claude-code' &&
    inPluginCache(target, { marketplace, plugin: 'doorway', command }) &&
    /^cache\/doorway\/doorway\/[^/]+\/bin\/doorway$/.test(target.split(path.sep).slice(-6).join('/'));
  if (!legacy && !inPluginCache(target, { marketplace, plugin, command })) return false;
  const root = path.dirname(path.dirname(target));
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'lib', 'environment.json'), 'utf8')).environment === env;
  } catch (e) {
    return e.code === 'ENOENT';            // that copy was removed by an update
  }
}

// Where the link goes: an existing link of ours, else the first writable folder on PATH. { dir, file, state }
// with state 'linked' (already right), 'stale' (ours, pointing elsewhere), 'new', 'taken' (a file we didn't make)
// or 'nowhere'.
export function plan({ home = os.homedir(), pathVar = process.env.PATH || '', bin = PLUGIN_BIN, name = TERMINAL_COMMAND } = {}) {
  const onPath = new Set(pathVar.split(PLATFORM.setup.pathSeparator).filter(Boolean).map(d => path.resolve(d)));
  const dirs = candidateDirs(home).filter(d => onPath.has(path.resolve(d)));
  for (const dir of dirs) {
    const file = path.join(dir, name);
    if (ourLink(file)) return { dir, file, state: fs.readlinkSync(file) === bin ? 'linked' : 'stale' };
  }
  for (const dir of dirs) {
    if (!writable(dir)) continue;
    const file = path.join(dir, name);
    let taken = false;
    try { fs.lstatSync(file); taken = true; } catch { /* free */ }
    return { dir, file, state: taken ? 'taken' : 'new' };
  }
  return { dir: null, file: null, state: 'nowhere' };
}

function link(file, bin) {
  const tmp = `${file}.doorway-${process.pid}`;
  fs.symlinkSync(bin, tmp);
  fs.renameSync(tmp, file);        // replaces only our own link: plan() said so
}

async function ask(question, input = process.stdin, output = process.stdout) {
  const rl = readline.createInterface({ input, output });
  try { return /^y(es)?$/i.test((await new Promise(resolve => rl.question(question, resolve))).trim()); } finally { rl.close(); }
}

export async function setup(args, out, { yes = args.includes('--yes'), interactive = process.stdin.isTTY === true, confirm = ask, bin = PLUGIN_BIN, layer = PLATFORM, ...where } = {}) {
  const name = where.name || TERMINAL_COMMAND;
  // A system with no folder to put a link in (Windows: a link needs Developer Mode, and the deploy does not need the
  // terminal command) says its own sentence and ends well, instead of a list of folders it tried that is empty.
  if (layer.setup?.none) { out(layer.setup.none); return 0; }
  if (!inPluginCache(bin)) {
    out(`${name} setup links the copy ${HOST.name} installed, and this one runs from ${bin}, outside its plugin cache. Nothing was changed.`);
    return 1;
  }
  const p = plan({ ...where, bin, name });
  if (p.state === 'linked') { out(`${p.file} already runs this plugin's ${name} (${bin}).`); return 0; }
  if (p.state === 'taken') { out(`There is already a ${p.file} that ${name} setup didn't make, so it's left as it is. Remove it first if you want the plugin's ${name} there.`); return 1; }
  if (p.state === 'nowhere') {
    out(`No folder on your terminal's PATH can take a link without sudo (tried ${candidateDirs(where.home).join(', ')}). In ${HOST.name}, ${name} works as it is; in a terminal, run ${bin}.`);
    return 1;
  }
  const what = `${p.state === 'stale' ? 'Point' : 'Add'} a link ${p.file} -> ${bin}`;
  if (!yes) {
    if (!interactive) { out(`${what}? Nothing was changed. Run ${name} setup --yes to do it.`); return 0; }
    if (!(await confirm(`${what}? It changes nothing else. [y/N] `))) { out('Nothing was changed.'); return 0; }
  }
  link(p.file, bin);
  out(`${p.state === 'stale' ? 'Pointed' : 'Added'} ${p.file} at this plugin's ${name}, so a new terminal window runs it. After a plugin update, the next ${HOST.name} session points it at the new copy.`);
  return 0;
}

// At the start of a session: point a link doorway setup made at this copy, if it points at an older one.
// Never makes a new link and never touches a file it didn't make. Returns the line it would say, or null.
export function refreshLink(options = {}) {
  const bin = options.bin || PLUGIN_BIN;
  if (!PLATFORM.setup) return null;           // a system the beta doesn't support yet: doorway setup never ran there
  if (!inPluginCache(bin)) return null;       // a checkout of the repository never re-points anything
  const p = plan({ ...options, bin });
  if (p.state !== 'stale') return null;
  link(p.file, bin);
  return `Pointed ${p.file} at this copy of the plugin.`;
}
