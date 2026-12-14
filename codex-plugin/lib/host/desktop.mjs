// cli-plugin/plugin/lib/host/desktop.mjs
// What only the desktop extension for the Claude desktop app's Chat tab has, as the engine uses it (the same fields as
// claude-code.mjs). Built from the documentation of desktop extensions (MCPB: github.com/modelcontextprotocol/mcpb,
// MANIFEST.md, and claude.com/docs/connectors/building/mcpb). On November 21, 2026 the real Claude desktop app (6.28899.2,
// from Anthropic's MSIX package) started the team's build of it on a Windows test machine, in the app's mode without a Claude account (the job
// .github/workflows/desktop-app.yml, runs 44850600475, 44851240640 and 44856209172): as a managed server, and by the app's own
// extension loader with its built-in Node.js. In one chat turn (run 44856209172) a session of the app's own Claude Code on the
// computer was offered our 7 tools under the managed server's name, the app asked before the call (a card with Deny, Always
// allow and Allow once), and after "Allow once" the engine's answer went back to the model (a stand-in). Not shown: a tool call
// through the extension as the app's own extension loader starts it (only the managed server's tools were offered), installing
// a .mcpb file through the app's own window, a signed-in Claude account, a real model, any system but Windows.
// - The Chat tab loads no plugin's local server (claude.com/docs/plugins/platform-support), so this is a separate
//   package: an extension bundle (a .mcpb file) that starts the same engine.
// - An extension has no hooks, no tool permissions and no "always ask" in its manifest. So this package has NO GUARD, and
//   no sentence of it may say or imply that one checks anything. The engine's own rules (never ask for a key value, key
//   values go into the dashboard) stay in the server's instructions.
// - The folder: the owner picks the project folders in the extension's settings (the manifest's user_config, type
//   "directory", multiple: true), and the app puts them into the server's command line after --folders, one argument
//   per folder (documented for "${user_config.KEY}" as one element of args). The engine looks at nothing outside them.
//   Seen on November 21, 2026 (app 6.28899.2): the app filled in ${__dirname} and ${user_config.project_folders} in every
//   start. What it passes when nothing is chosen, or in a version we have not seen, is not documented: anything after
//   --folders that is not an absolute path of a folder that exists is dropped without a word.
// - The waits: how long the app waits for a tool is not documented, so the careful numbers of the Codex layer.
// - The client name the app sends in initialize is not documented. Seen on November 21, 2026: the chat page's client calls
//   itself claude-ai (0.1.0), the app's short probe of its own "<display name>-era-probe" (1.0.0), and a managed server of
//   the app's third-party mode gets claude-desktop-3p. This layer still depends on no client name.

import fs from 'node:fs';
import path from 'node:path';
import { CODEX } from './codex.mjs';

// The folders the owner chose, from the words after --folders in argv (the engine's own command line): only values that
// are absolute paths of folders that exist, each once, in the order given. An unsubstituted ${user_config...} text, an
// empty value, a relative path and a file are dropped, without a word. No --folders: none.
export function foldersFromArgv(argv = process.argv) {
  const at = Array.isArray(argv) ? argv.indexOf('--folders') : -1;
  if (at < 0) return [];
  const out = [];
  for (const value of argv.slice(at + 1)) {
    if (typeof value !== 'string' || !value || !path.isAbsolute(value)) continue;
    try { if (!fs.statSync(value).isDirectory()) continue; } catch { continue; }
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

// Where the owner changes the folders, in one line (project.mjs and the sentences below use it).
const SETTINGS = "in the extension's settings (open Doorway's .mcpb file with the Claude desktop app, then choose Configure)";

// The update line's words, when the backend's oldest supported version (min) is newer than this extension's (version).
const updateLine = (version, min) =>
  `This Doorway extension (${version}) is older than Doorway supports (${min}). Install the newer .mcpb file that Doorway gives out, then start a new chat.`;

let read = null;     // the folders, read once from this process's own command line, the first time anything asks

export const DESKTOP = Object.freeze({
  id: 'desktop',
  name: 'Claude Desktop',
  // The app gives the engine no folder of its own (no CLAUDE_PROJECT_DIR, no roots that are documented): every tool that
  // takes project_dir requires it, and it must lie in one of the owner's folders (folders, project.mjs).
  projectDir: () => null,
  requireProjectDir: true,
  // The owner's folders, as an array; read lazily so that a package that never asks (every other layer's code is in the
  // same lib/) never looks at its command line.
  get folders() { return (read ??= Object.freeze(foldersFromArgv(process.argv))); },
  // Not documented for a local server in the app: 45 seconds at most, as in the Codex layer.
  waits: CODEX.waits,
  callSeconds: CODEX.callSeconds,
  // The AI has no shell of its own through this package: the copy and the server steps go through doorway_sync and doorway_run.
  shellReachesServer: false,
  // Does this package give the owner the plugin's command in a terminal? No: a sentence that says "run <command> ..."
  // is said only where this is true (recovery.mjs, tools/create.mjs, loginProtocol.mjs).
  terminalCommand: false,
  // No skill here asks before a copy: doorway_sync takes approved: true, as doorway_create_app does (tools/sync.mjs).
  copyNeedsYes: true,
  // Claude Code's mark for "ask before every call" (host/claude-code.mjs). Whether the desktop app reads it for an
  // extension's tool is not documented and not tried; a tool that does not know the key ignores it. This package has
  // no guard: if the app asks the owner before a tool call, that question is the only yes there is.
  alwaysAsk: Object.freeze({ 'anthropic/requiresUserInteraction': true }),
  denyRules: CODEX.denyRules,
  updateLine,
  inPluginCache: () => false,
  // No deployCommand and no deploySkill: the Chat tab has no command and loads no skill from an extension.
  guardBlocksFrom: null,
  words: Object.freeze({
    projectDirDefault: "Required: the project folder, as an absolute path (one of the folders chosen in this extension's settings, or a folder inside one).",
    // What `--help` says about the server command, which takes the folders.
    mcpUse: 'mcp --folders <folder>...',
    mcpWhat: "Run the extension's MCP server on stdio, for the project folders given",
    loginNotices: 'update or files_moved',
    statusReady: CODEX.words.statusReady,
    onboarding: 'Check folder.next first. Stop on declined or account_unknown. Require creation.allowed for new apps only. Verify existing app URLs and visibility.',
    // The last sentence of doorway_inspect's description (tools/inspect.mjs): no skill here says when to call it.
    inspectWhen: 'Call after doorway_login says signed_in, before the plan or the redeploy question, and again if you called it before the sign-in.',
    // What doorway_login's signed_in result says next (tools/login.mjs): no skill here says to inspect after the sign-in.
    signedInNext: 'Before any plan or redeploy question, call doorway_inspect, also if you called it before the sign-in: only an inspect made after the sign-in says whether this project\'s app is in the owner\'s account.',
    // The server's instructions for a deploy: the order of the tools, then what this extension cannot do.
    instructionsDeploy: () => 'To deploy, follow this order: doorway_login, doorway_inspect with project_dir (one of the folders the owner chose for this extension), ' +
      'a plan of at most 70 words, the owner\'s explicit approval, doorway_create_app, doorway_status until ready, doorway_sync, then doorway_run for deploy, restart, health and the log. ' +
      'Never run rsync or ssh yourself: the copy and the server steps go through those two tools. ' +
      'This extension has no tool that changes the project\'s files. When the project needs a change before it can run on Doorway (a Procfile, a deploy.sh, a /health route, the identity helper, or what other_issuer.fix says), ' +
      'say what is needed and change nothing without the owner\'s yes; Doorway\'s plugin for Claude Code makes these changes as part of a deploy. ' +
      'Call doorway_sync with approved: true, and only after the owner\'s yes to the plan or to the redeploy question. To deploy again to the app this project already has, skip the plan and doorway_create_app: say in one sentence which app it is, then ask "Redeploy to <url>?" with the app\'s address as the last words of your message, even when the owner already asked for a redeploy, and end your turn. ' +
      'Only a doorway_inspect made after doorway_login says signed_in tells which app that is: project_app with in_your_apps: true. Ask a redeploy question only after such an inspect; if you inspected before the sign-in, call doorway_inspect again first. Without project_app, nothing in the project names its app: for a redeploy, ask the owner which app it is and don\'t pick one by its name. If project_app has tell_the_owner, tell the owner that and do what project_app.next says; never offer to copy this project into another app, because that replaces what runs there. ' +
      'If the owner names an app other than project_app themselves, give no list of choices, ask no question about a copy yet, and copy nothing yet. After anything project_app tells you to say, say that the Procfile\'s DOORWAY_APP_HOST must name that app\'s host before a copy there, that no tool here changes files, so the owner changes that line, and that the copy then replaces what runs there; then end your turn. When the owner says the line is changed, call doorway_inspect again. ' +
      'No tool here signs out or switches Doorway accounts. To switch, the owner removes this laptop on the Doorway dashboard of the account signed in now (Laptops, Remove); then you call doorway_login, and on the approval page the owner chooses "Not you? Sign out" and approves with the other account.',
    // A tool that needs a sign-in and has none (mcp.mjs): this package puts no command in a terminal, so the sentence
    // names the tool, not "Run <command> login".
    signedOut: 'Not signed in to Doorway. Call doorway_login.',
    // A call that still runs when its time is up (host/limit.mjs).
    outOfTime: name => `${name} didn't finish in the time one call may take, so it stopped waiting. Call ${name} again with the same arguments: anything it already started goes on.`,
    // project.mjs, where the owner's folders are the only folders: no folder chosen, no project_dir, one outside, a chosen folder that is no project.
    noFolders: `Doorway was not given a project folder: choose one ${SETTINGS}, then start a new chat.`,
    needsProjectDir: 'Nothing was done: this tool needs project_dir, the project folder as an absolute path.',
    outsideFolders: folders => `Doorway looks only at the project folders you chose (${folders.join(', ')}): add this project's folder ${SETTINGS}, then start a new chat.`,
    badChosenFolder: why => `The folder you chose ${SETTINGS} is not a project folder (${why}): choose the project's own folder instead.`,
  }),
});
