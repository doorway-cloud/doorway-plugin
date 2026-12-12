// cli-plugin/plugin/lib/host/cowork.mjs
// What only Cowork (the Claude desktop app's Cowork tab) has, as the engine uses it (the same fields as claude-code.mjs).
// Built from Anthropic's pages. On November 21, 2026 the real Claude desktop app (6.28899.2) ran it on a Windows test machine, in the app's
// mode without a Claude account, with a stand-in for the model (the job .github/workflows/desktop-app.yml, runs 44858809674, 44863256550,
// 44864534043, 44865525895 and 44868531818): the app passed it to its own Claude Code on the computer (the third way below), our guard
// refused the read of a secret file there, and the plugin's doorway_inspect answered after the app's question and one "Allow once". Until
// piece CH1 the engine took the session's own working folder (the empty host-cwd folder that the app makes) as the project when no folder
// was chosen; the rule now is that in the app's own session on the computer that folder is never the project: project_dir must be one of
// the task's folders (the session's outputs folder and the folders of the app's own record of the session) or inside one. With a folder
// connected to the task (by the administrator's pre-selected folder, run 44863256550) the session's Claude Code got it as --add-dir, the
// app's record of the session named it under userSelectedFolders, the engine took it as a task folder, doorway_inspect with project_dir
// answered for it, and our guard refused a secret file inside it. With no folder given, doorway_inspect got the engine's own sentence
// ("this tool needs project_dir"). The session's own tool for commands (mcp__workspace__bash) was asked to print the secret file and got
// our guard's refusal (runs 44864534043 and 44865525895). In run 44868531818, with no folder pre-selected, the model asked the app for the
// folder with the app's own tool (mcp__cowork__request_cowork_directory), the app asked the person (two buttons only, Deny and Allow), and
// after "Allow" the folder was in the app's record and doorway_inspect with project_dir answered for it. In that session the plugin's
// server connects some seconds after the session starts (the app's log calls it "late-connect"): in one of two runs (run 44859938523) the
// plugin's tools were not yet offered 1.2 seconds after the turn's first request, and in the other (run 44858809674) they were offered 0.6
// seconds after it. On macOS (the second run of the macOS job, 44874660628, on GitHub's macOS machine) the app started the session's Claude Code in
// /var/empty, and handed the session's settings folder through a link because its data folder, below "Application Support", has a space in its path; so
// CLAUDE_PLUGIN_DATA is <link>/plugins/data/<name>, and hostLayout (below) checks the name .claude on the link's real path: before that, every Doorway call
// in such a session said that the engine could not read which folders the task has. Not shown: Cowork with a Claude account, a folder that the person chose with the app's own folder picker, a command for
// the app's command tool in another shape than the one tried, the skill in use, a deploy, any system but Windows.
// - Anthropic's pages say Cowork runs Claude Code on the computer, and the AI's shell commands in a virtual machine
//   (claude.com/docs/cowork/hipaa-setup, "Check which Claude Code managed settings apply in Cowork" and "Limit network
//   access for Cowork shell commands"). Of a plugin's local server the page says only that it "Loads when the Cowork
//   session runs on your computer" (claude.com/docs/plugins/platform-support). A reading of the desktop app's own code
//   on November 20, 2026 (its macOS app 6.6395.1; packed code, read and not run, and such a reading can be wrong)
//   shows three ways the app has. Which one a task takes is decided inside the app and by switches the code does not
//   show: not known with a Claude account (never tried there), and only a try shows it. The first-look record's platform field and the
//   folder doorway_inspect names (/sessions/... or /Users/...) tell which it was. This layer has an answer for each:
//   1. Inside the virtual machine. The session's Claude Code is /usr/local/bin/claude there, its folder is
//      /sessions/<name>, the person's folder is mounted below /sessions/<name>/mnt/, and the plugin is handed to it
//      with --plugin-dir. That Claude Code then starts the plugin's server itself (that last step is in Claude Code,
//      not in the app's code: inferred). By the code this is the usual way for a plugin a person put on their own
//      account. The engine then runs as on a Linux computer: the team's build answers, the production build says it is
//      not open on that system, a sign-in is needed inside that machine, and Cowork's network limits decide whether
//      Doorway can be reached. By the app's code, the home folder there is the same folder, /sessions/<name>: the
//      sign-in and Doorway's files lie in it, so they last for one task. The person's folders are mounted below
//      mnt/, beside folders that are no project (outputs is where the AI builds, uploads holds the person's
//      attachments, and every name that starts with a dot is the app's own, the plugin's read-only copy among them).
//      There project_dir must name a folder below mnt/ (taskLayout, below, a function of this layer; project.mjs applies it), because the
//      session's folder is never the project; and a failed connection, a missing answer in time or a bare 403 from Doorway gets one more sentence (connectionHint).
//   2. On the person's computer, started by the app (the code's "desktop host bridge", used for plugins whose servers
//      the app itself runs, by the code those an organisation hands out; such a plugin goes to the virtual machine's
//      Claude Code with --plugin-dir-no-mcp). Only CLAUDE_PLUGIN_ROOT is filled in, a ${CLAUDE_PROJECT_DIR} stays as it
//      is written, a server whose config asks for a person's settings (user_config) is dropped, and roots are offered
//      only to a server registered at run time. Then every tool that needs a folder answers words.noFolder, and that
//      sentence names the way that works (Claude Code).
//   3. Claude Code on the person's computer (the code's "host loop" mode for a Cowork session, behind a switch). Then
//      the engine has the sign-in and the key on the computer, the AI's shell can't reach the app's server with
//      Doorway's key, and a deploy uses doorway_sync and doorway_run, as this layer was first built to do.
// - A plugin for Cowork is installed on the owner's claude.ai account, and "A plugin you install on your account also
//   appears in Claude Code as a synced plugin at the next session start" (the same page). So Claude Code may start
//   this package too, as <name>@synced, with its hooks and its server. Not beside the Claude Code package of the same
//   name: "When an enabled plugin from any other origin matches its name, Claude Code loads that plugin and reports
//   the synced copy as not loaded" (code.claude.com/docs/en/plugins/loading, "Name conflicts"). Started by Claude
//   Code this layer still works: the folder Claude Code names, shorter waits, and the deploy through the tools.
// - The folder: not documented for a plugin's server in Cowork. The engine takes it only from the app, never from the
//   AI alone: CLAUDE_PROJECT_DIR when it names a folder on this computer, else the first folder the app answers to
//   MCP roots/list (roots, below; lib/mcp.mjs asks), else none, and then every tool that needs one says words.noFolder.
//   In way 2 above, the app gives a plugin's server no folder, and every tool that needs one answers words.noFolder.
// - The waits: not documented for a local server in Cowork, so the careful numbers of the Codex layer.
// - No second layer for secret files: Cowork's pages show nothing like deny rules for file reads.

import fs from 'node:fs';
import path from 'node:path';
import { DEPLOY_COMMAND, DEPLOY_SKILL } from '../constants.mjs';
import { CODEX } from './codex.mjs';

// The update line's words, when the backend's oldest supported version (min) is newer than this plugin's (version).
// Cowork's plugins are managed in the desktop app (claude.com/docs/cowork/guide/plugins); the exact clicks are a test.
const updateLine = (version, min) =>
  `This Doorway plugin (${version}) is older than Doorway supports (${min}). Update it in the Claude desktop app under ` +
  'Customize > Plugins, then start a new Cowork task.';

// The folder CLAUDE_PROJECT_DIR names, when it is an absolute path to a folder on this computer; else null. In Cowork
// it may hold the virtual machine's path, which the engine on the computer can't open (not documented).
export function projectDirFromEnv(env = process.env) {
  const dir = env.CLAUDE_PROJECT_DIR;
  if (typeof dir !== 'string' || !dir || !path.isAbsolute(dir)) return null;
  try { return fs.statSync(dir).isDirectory() ? dir : null; } catch { return null; }
}

// Cowork's virtual machine, as the app's code lays it out (read, not seen): the system is Linux, the session's folder is
// one folder directly inside /sessions, and it holds mnt/. Then the task's folders are the folders directly inside mnt/
// whose name does not start with a dot and is not uploads, by their real paths (a link that leads out of mnt/ does not
// count), sorted. Returns { session, mnt, folders } with real paths, or null where the layout does not hold. system and
// sessions are parameters so a test can use a scratch folder; no variable and no file switches this on or off.
function vmLayout(given, { system = process.platform, sessions = '/sessions' } = {}) {
  if (system !== 'linux' || typeof given !== 'string' || !given || !path.isAbsolute(given)) return null;
  const real = p => { try { return fs.realpathSync(p); } catch { return null; } };
  const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const session = real(given), top = real(sessions);
  if (!session || !top || path.dirname(session) !== top || session === top || !isDir(session)) return null;
  const mnt = real(path.join(session, 'mnt'));
  if (mnt !== path.join(session, 'mnt') || !isDir(mnt)) return null;
  let names;
  try { names = fs.readdirSync(mnt); } catch { return null; }
  const folders = new Set();
  for (const name of names) {
    if (name.startsWith('.') || name === 'uploads') continue;
    const at = real(path.join(mnt, name));
    if (at && isDir(at) && path.dirname(at) === mnt) folders.add(at);
  }
  return { session, mnt, folders: [...folders].sort() };
}

// The app's own session on the person's computer (CH1 part A; read in the desktop app's code, seen in two runs' file lists
// on a Windows machine, never in a real record file). The app starts every such session in a folder of its own, <S>/host-cwd
// (where it is not Windows it may be /var/empty), and a folder the person connects never becomes the working folder: so the
// folder the engine is told is never the project. <S>, the session's folder, holds the folders outputs and uploads. The
// connected folders are in the app's record of the session, local_<name of S>-<anything>.json beside <S>, under the key
// userSelectedFolders (the engine is given no list of them: six CLAUDE_ variables only).
const EMPTY = '/var/empty';
const MAX_RECORD_BYTES = 16 * 1024 * 1024;
const caseless = process.platform !== 'linux';    // the disks of every other system may ignore letter case (as project.mjs does)
const norm = p => (caseless ? p.toLowerCase() : p);
const realOf = p => { try { return fs.realpathSync.native(p); } catch { try { return fs.realpathSync(p); } catch { return null; } } };
const dirOf = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const inside = (base, p) => { const r = path.relative(norm(base), norm(p)); return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r)); };

// <S> for a session folder that holds outputs and uploads, or null.
const sessionAt = dir => { const at = dir && realOf(dir); return at && dirOf(path.join(at, 'outputs')) && dirOf(path.join(at, 'uploads')) ? at : null; };

// The connected folders from the app's record, as a list of real paths (it may be empty: the record was read and names no
// folder), or null for "not known" (no file, two files, a link, too large, no JSON, no such key, not an array). Only the
// key userSelectedFolders is used. The file can hold the task's whole conversation: nothing else of it is kept, logged
// or returned, and the entries that are not folders on this computer are dropped without being written anywhere.
// A connected folder that holds <S> is kept: a person who connects their home folder holds the app's data folder with it.
function connectedFolders(session) {
  try {
    const beside = path.dirname(session), prefix = `local_${path.basename(session)}-`;
    const found = fs.readdirSync(beside).filter(n => n.startsWith(prefix) && n.endsWith('.json'));
    if (found.length !== 1) return null;
    const file = path.join(beside, found[0]);
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > MAX_RECORD_BYTES) return null;
    const list = JSON.parse(fs.readFileSync(file, 'utf8'))?.userSelectedFolders;
    if (!Array.isArray(list)) return null;
    const out = new Set();
    for (const entry of list) {
      if (typeof entry !== 'string' || !path.isAbsolute(entry) || !dirOf(entry)) continue;
      const at = realOf(entry);
      if (!at || inside(session, at)) continue;       // <S> itself or inside it; a folder that holds <S> (a home folder) is kept
      out.add(at);
    }
    return [...out].sort();
  } catch { return null; }
}

// The host layout: { host: true, session, how, outputs, parent, recorded, folders } or null. how: 'folder' (the folder told is
// <S>/host-cwd) or 'plugin_data' (CLAUDE_PLUGIN_DATA is <S>/.claude/plugins/data/<name>, or <link>/plugins/data/<name> where <link> leads to
// <S>/.claude; used only where the folder told is /var/empty or lies inside <S>). On macOS the app's data folder is below "Application Support",
// a path with a space, and the app (its function gAa, read in its code) then hands the session's settings folder to the session's Claude Code
// through a link, <temp folder>/claude-hostloop-plugins/<16 hex>: CLAUDE_PLUGIN_DATA is <link>/plugins/data/<name>, the third folder above it is named
// by the link and not .claude, and the folder told is /var/empty (the second run of the macOS job, 44874660628, showed all of it: "[HostLoop] Staged
// plugin: .../claude-hostloop-plugins/35f6595193f8919c -> .../<S>/.claude", cwd '/var/empty'). So the name .claude is checked on the real path; run
// 44876120093 then showed the session found this way on macOS, and that in a chat of the app (a machine that cannot run a virtual machine gets only chats,
// no Cowork task) the app's record has no connected folder, so every project folder is refused there; session is null (how null) for /var/empty without a session found. outputs: <S>/outputs,
// where the AI builds (a task folder, as in the virtual machine; <S>/host-cwd and <S>/uploads never are). parent: the folder
// that holds <S> (it holds every session's folder, the app's plugins and its memory: nothing in it is a project but outputs).
// recorded: the folders of the app's record, a list or null ("not known"). folders: the task's folders, outputs and the
// recorded ones, sorted; null where there is no session.
function hostLayout(given, vars) {
  if (typeof given !== 'string' || !given || !path.isAbsolute(given)) return null;
  const at = realOf(given);
  if (!at) return null;
  const empty = realOf(EMPTY) === at || at === EMPTY;
  let session = null, how = null;
  if (path.basename(at) === 'host-cwd' && (session = sessionAt(path.dirname(at)))) how = 'folder';
  else {
    session = null;
    const data = typeof vars?.CLAUDE_PLUGIN_DATA === 'string' && path.isAbsolute(vars.CLAUDE_PLUGIN_DATA) ? path.resolve(vars.CLAUDE_PLUGIN_DATA) : null;
    if (data) {
      const up0 = path.dirname(data), up1 = path.dirname(up0), given3 = path.dirname(up1);
      if (path.basename(up0) === 'data' && path.basename(up1) === 'plugins' && path.basename(data) !== '') {
        // The name .claude is checked on the real path of the settings folder, not on the path as given: on macOS the app's data folder has a space
        // in its path ("Application Support"), so the app hands the settings folder through a link named by 16 hex characters (run 44874660628).
        const settings = path.basename(given3) === '.claude' ? given3 : realOf(given3);
        if (settings && path.basename(settings) === '.claude') {
          const found = sessionAt(path.dirname(settings));
          if (found && (empty || inside(found, at))) { session = found; how = 'plugin_data'; }
        }
      }
    }
  }
  if (!session && !empty) return null;
  if (!session) return { host: true, session: null, how: null, outputs: null, parent: null, recorded: null, folders: null };
  const outputs = realOf(path.join(session, 'outputs')) ?? path.join(session, 'outputs');
  const recorded = connectedFolders(session);
  return { host: true, session, how, outputs, parent: path.dirname(session), recorded, folders: [...new Set([outputs, ...(recorded ?? [])])].sort() };
}

// Both layouts, the virtual machine's first (exactly as it was). The host layout reads the app's record at every call.
// where.vars: the variables, only tests give them.
export function taskLayout(given, where = {}) {
  return vmLayout(given, where) ?? hostLayout(given, where.vars ?? process.env);
}

// Kinds and counts only, for the first-look record (never a path): { layout: 'vm'|'host'|'none', found: 'folder'|
// 'plugin_data'|null, folders: a count or null for "not known" }.
export function layoutFacts(given, where = {}) {
  let l = null;
  try { l = taskLayout(given, where); } catch { /* none */ }
  if (!l) return { layout: 'none', found: null, folders: null };
  if (l.host) return { layout: 'host', found: l.how, folders: l.recorded ? l.recorded.length : null };   // the record's folders, outputs not counted
  return { layout: 'vm', found: null, folders: l.folders.length };
}

// The one more sentence a failed connection to Doorway gets in that layout (api.mjs); '' anywhere else. The folder is
// the one the engine's own folder rule starts from. here and where: only tests give them (taskLayout's parameters).
function connectionHint(apiHost, here = projectDirFromEnv() ?? process.cwd(), where = {}) {
  let layout = null;
  try { layout = vmLayout(here, where); } catch { /* not in that layout */ }   // the virtual machine's only: on the computer there is no sandbox
  if (!layout) return '';
  return `This Cowork task runs in a sandbox that reaches only the hosts its network setting allows, and Doorway (${apiHost}) may not be among them. ` +
    "Tell the owner: allow that host for Cowork, or deploy with Doorway's plugin in Claude Code.";
}

const NONE = Object.freeze([]);

export const COWORK = Object.freeze({
  id: 'cowork',
  name: 'Cowork',
  projectDir: () => projectDirFromEnv(),
  // In Cowork's virtual machine (taskLayout) the folder rule is the task's folders (project.mjs); elsewhere nothing changes.
  taskLayout,
  layoutFacts,
  connectionHint,
  projectDirVariable: 'CLAUDE_PROJECT_DIR',  // its name, for the first-look record (firstlook.mjs)
  // Where projectDir() gives none: ask the app for its roots (MCP roots/list) once it says it has them, and wait at
  // most timeoutMs for the answer before a tool call goes on without a folder.
  roots: Object.freeze({ timeoutMs: 3000 }),
  // Not documented for a local server in Cowork: 45 seconds at most, as in the Codex layer.
  waits: Object.freeze({ login: Object.freeze({ max: 45, default: 40 }), status: Object.freeze({ max: 45, default: 40 }),
    sync: Object.freeze({ max: 45, default: 40 }), run: Object.freeze({ max: 45, default: 40 }) }),
  // The AI's shell runs in Cowork's virtual machine, without Doorway's key (deploy_with: "tools").
  shellReachesServer: false,
  // Does this package give the owner the plugin's command in a terminal? No: a sentence that says "run <command> ..."
  // is said only where this is true (recovery.mjs, tools/create.mjs, loginProtocol.mjs).
  terminalCommand: false,
  // Claude Code's mark for "ask before every call" (host/claude-code.mjs). Whether Cowork reads it is not documented
  // and not tried; a tool that does not know the key ignores it.
  alwaysAsk: Object.freeze({ 'anthropic/requiresUserInteraction': true }),
  denyRules: Object.freeze({ rules: NONE, missing: () => [], notice: () => ({}), file: () => null }),
  updateLine,
  // Where Cowork keeps an installed plugin is not documented, so no copy counts as installed: the engine then never
  // points the terminal's link at this copy (setup.mjs), which has no bin/ folder anyway.
  inPluginCache: () => false,
  // Commands in Cowork: "Loads; you run it by typing /plugin-name:command" (claude.com/docs/plugins/platform-support),
  // which is the form of Claude Code's own.
  deployCommand: DEPLOY_COMMAND,
  deploySkill: DEPLOY_SKILL,
  // Which client name Cowork gives, and whether its hooks block a call when the hook fails, are not documented: no
  // version to warn about.
  guardBlocksFrom: null,
  words: Object.freeze({
    projectDirDefault: 'The project folder, as an absolute path. In a Cowork task it is needed: one of the task\'s folders, or a folder inside one. ' +
      'Where Claude Code starts this plugin, it defaults to the Claude Code project folder.',
    noFolder: 'Doorway was not told which folder this Cowork task works in, so it cannot deploy from Cowork yet. ' +
      'Tell the owner that, and that this project can be deployed with Doorway\'s plugin in Claude Code (the desktop app\'s Code tab, or a terminal).',
    // project.mjs, in Cowork's virtual machine: the session's folder is no project, the task's folders are. The three
    // sentences for no project_dir, a folder outside, and a task with no folder at all.
    needsTaskProjectDir: folders => folders.length
      ? `Nothing was done: this tool needs project_dir, the project folder as an absolute path. This Cowork task's folders are: ${folders.join(', ')}.`
      : 'Nothing was done: this Cowork task has no folder yet. The owner can add the project\'s folder to the Cowork task.',
    outsideTaskFolders: folders => folders.length
      ? `Doorway looks only at the folders of this Cowork task (${folders.join(', ')}): give project_dir as one of them or a folder inside one. If the project lies elsewhere, the owner can add its folder to the Cowork task.`
      : 'This Cowork task has no folder yet, so there is no project for Doorway to look at. The owner can add the project\'s folder to the Cowork task.',
    // project.mjs, in the app's own session on the computer, when the app's record of the connected folders can't be read.
    noTaskList: 'Nothing was done: Doorway could not read which folders this Cowork task has. The Claude desktop app keeps that list, and this plugin could not find it there. ' +
      'Tell the owner that, and that this project can be deployed with Doorway\'s plugin in Claude Code (the desktop app\'s Code tab, or a terminal).',
    // Before a sign-in: this package puts no command in a terminal (inPluginCache), so "Run <command> login" would
    // lead nowhere; the tool is named instead, as in the desktop extension.
    signedOut: 'Not signed in to Doorway. Call doorway_login.',
    // What doorway_status returns once ready, where the deploy goes through the tools: the Codex layer's sentence.
    statusReady: CODEX.words.statusReady,
    // The server's instructions for a deploy: Claude Code's first words (the command and the skill), then the tools
    // path, since doorway_status returns no rsync command here.
    instructionsDeploy: skill => `To deploy, the owner runs ${DEPLOY_COMMAND}; follow the ${skill} skill: doorway_login, doorway_inspect, ` +
      'a plan of at most 70 words, the owner\'s explicit approval, doorway_create_app, doorway_status until ready, doorway_sync, then doorway_run for deploy, restart, health and the log. ' +
      'Do not run rsync or ssh yourself: with this package the copy and the server steps go through those two tools.',
  }),
});
