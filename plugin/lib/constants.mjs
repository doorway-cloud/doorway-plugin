// cli-plugin/plugin/lib/constants.mjs
// Fixed settings for one build of the doorway CLI and plugin. The values that
// differ between environments come from environment.json, which the build
// (scripts/build.mjs) writes from environments/<name>.json; the repository's own
// copy is the team's test build. Nothing here is read from the process environment on
// purpose: a project's own Claude Code settings can set environment variables for
// Claude Code and its MCP servers, so an override here could send the owner's
// sign-in to another host.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SETTINGS = Object.freeze(JSON.parse(fs.readFileSync(fileURLToPath(new URL('./environment.json', import.meta.url)), 'utf8')));

// The AI tool this package is for, fixed when the package is built: host.json beside this file, never an
// environment variable or a project file. A missing file means Claude Code. What only that tool knows is in host/;
// the tool names are here because the guard hook loads this file and nothing it doesn't need.
// One row per AI tool: how it names an MCP server's tools.
const TOOL_PREFIXES = {
  // mcp__plugin_<plugin>_<server>__<tool>, any character outside A-Z a-z 0-9 _ - as _
  // (code.claude.com/docs/en/mcp, plugin-provided MCP servers).
  'claude-code': (plugin, server) => `mcp__plugin_${plugin.replace(/[^A-Za-z0-9_-]/g, '_')}_${server}__`,
  // mcp__<server>__<tool>, with no plugin part, any character outside A-Z a-z 0-9 _ as _ (openai/codex at 0e8c768:
  // codex-rs/codex-mcp/src/tools.rs normalize_tools_for_model_with_prefix, mcp/mod.rs sanitize_responses_api_tool_name;
  // core/src/tools/handlers/mcp.rs hook_tool_name_for gives hooks the same name).
  codex: (plugin, server) => `mcp__${server.replace(/[^A-Za-z0-9_]/g, '_')}__`,
  // Not documented for Cowork, which runs Claude Code on the computer (claude.com/docs/cowork/hipaa-setup): Claude
  // Code's form, to be checked in the first try (the record of firstlook.mjs shows the names hooks see).
  cowork: (plugin, server) => `mcp__plugin_${plugin.replace(/[^A-Za-z0-9_-]/g, '_')}_${server}__`,
  // The desktop extension (no hooks, so no guard reads this): not documented; the plain form, as for Codex.
  desktop: (plugin, server) => `mcp__${server.replace(/[^A-Za-z0-9_]/g, '_')}__`,
};
// One row per AI tool: what this build's MCP server is called. Claude Code puts it inside the plugin's own name, so
// 'doorway' is enough there. Codex gives every plugin's server one global name and skips a second server with the
// same name (openai/codex codex-rs/core-plugins/src/loader.rs, "skipping duplicate plugin MCP server name"), so there
// it is the build's plugin name and two builds never share one.
const SERVER_NAMES = {
  'claude-code': () => 'doorway',
  codex: plugin => plugin,
  cowork: () => 'doorway',
  desktop: plugin => plugin,       // one extension per build, so two builds never share a name
};
function hostId(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return 'claude-code'; throw e; }
  let id;
  try { id = JSON.parse(text)?.host; } catch { /* not JSON: refused below */ }
  if (typeof id === 'string' && Object.hasOwn(TOOL_PREFIXES, id)) return id;
  throw new Error(`This Doorway build names an AI tool it doesn't know in lib/host.json (${String(JSON.stringify(id ?? null)).slice(0, 40)}).`);
}
export const HOST_ID = hostId(fileURLToPath(new URL('./host.json', import.meta.url)));

export const ENV = SETTINGS.environment;
export const VERSION = SETTINGS.version;                     // also in package.json and plugin/.claude-plugin/plugin.json
export const API_BASE = SETTINGS.api_base;                   // creator API under /v1/ and the creator pages
export const DASHBOARD_URL = `${API_BASE}/dashboard`;
export const IDENTITY_ISSUER = SETTINGS.identity_issuer;     // "iss" of the gate's Doorway-Identity note
export const IDENTITY_HEADER = 'Doorway-Identity';
// Where this environment's apps live: https://<subdomain>.<APPS_DOMAIN>. doorway_inspect returns it, and the
// address it suggests, so the plan names the real address instead of a placeholder.
export const APPS_DOMAIN = SETTINGS.apps_domain;
export const APPS_DOMAINS = Object.freeze([APPS_DOMAIN, ...SETTINGS.alternate_apps_domains]);
// Only the build determines which domains can appear in a deployment plan or create request.
export function appsDomain(value = APPS_DOMAIN) {
  if (!APPS_DOMAINS.includes(value)) throw new Error(`apps_domain must be one of: ${APPS_DOMAINS.join(', ')}`);
  return value;
}
export const appUrl = (subdomain, domain) => `https://${subdomain}.${appsDomain(domain)}`;
export const MARKETPLACE = SETTINGS.marketplace;             // stable even when the plugin name changes
export const PLUGIN_NAME = SETTINGS.plugin_name;            // the plugin's name in plugin.json and the marketplace
export const PLUGIN_ID = `${PLUGIN_NAME}@${MARKETPLACE}`;
export const BRAND = SETTINGS.brand_name;
// Use only on our own copy. Preserve protocol names, commands and paths.
export const brandText = text => text.replace(/(?<![\w/\\-])Doorway\b(?![-/\\])/g, BRAND);
export const DISPLAY_NAME = SETTINGS.display_name;              // plugin.json's displayName and the MCP server's title
export const MCP_SERVER = SERVER_NAMES[HOST_ID](PLUGIN_NAME);   // the server's name in .mcp.json (Codex: mcp.json)
// What the AI tool calls this server's tools, before the tool's own name (TOOL_PREFIXES above).
export const TOOL_PREFIX = TOOL_PREFIXES[HOST_ID](PLUGIN_NAME, MCP_SERVER);
// One row per AI tool: the server's identity in a hook input's mcp_server.name, or null where it is not known.
// Claude Code gives a plugin's server as plugin:<plugin>:<server>, with "source": "plugin" (seen in Claude Code 2.1.346's
// PreToolUse input, December 12, 2026: {"name":"plugin:<plugin>:doorway","source":"plugin"}). The tool prefix is
// the same two names joined by _ instead of : (TOOL_PREFIXES), and a user's or a project's server can take that whole
// joined name as its own (plugin_<plugin>_doorway), so its tools get exactly our tools' full names; Claude Code
// refuses a server name with :, so only a plugin's server has this identity. Cowork and the others: not seen, null.
const SERVER_IDS = {
  'claude-code': (plugin, server) => `plugin:${plugin}:${server}`,
  codex: () => null,
  cowork: () => null,
  desktop: () => null,
};
export const MCP_SERVER_ID = SERVER_IDS[HOST_ID](PLUGIN_NAME, MCP_SERVER);
export const DEPLOY_COMMAND = `/${PLUGIN_NAME}:deploy`;        // commands/deploy.md
export const DEPLOY_SKILL = `${PLUGIN_NAME}:deploy-steps`;     // skills/deploy-steps
// The CLI's name: its file in bin/ (so two builds' bin/ folders on Claude's PATH never hold the same name), the
// name doorway setup links on the terminal's PATH, and the name every message tells the owner to type.
export const TERMINAL_COMMAND = SETTINGS.terminal_command;
export const CLI = TERMINAL_COMMAND;
export const FILES_DIR = SETTINGS.files_dir;                 // under the home folder: hosts.json, ssh_config, known_hosts
export const MOVED_FROM = SETTINGS.moved_from || null;       // where an older build kept them, moved once (migrate.mjs)
// The systems this build is open on, by each system layer's key (mac, linux, windows), besides what platform/ supports: opening one in a
// build is a settings change (docs/opening-a-system.md). A missing list opens nothing.
export const OPEN_SYSTEMS = Object.freeze(Array.isArray(SETTINGS.systems) ? [...SETTINGS.systems] : []);
// The team's build only (first_look in its settings file): a record of what an AI tool tells the plugin, names and
// kinds only (firstlook.mjs). Absent in the production build, where none of that code runs.
export const FIRST_LOOK = SETTINGS.first_look === true;
export const FILES_SHOWN = `~/${FILES_DIR}`;
export const SSH_CONFIG_SHOWN = `${FILES_SHOWN}/ssh_config`;
export const KNOWN_HOSTS_SHOWN = `${FILES_SHOWN}/known_hosts`;

export const KEYCHAIN_SERVICE = SETTINGS.keychain_service;
// The owner's own deny rules for Claude Code's user settings: Claude Code takes no permission rules from a plugin,
// and a file named with @ in a prompt reaches Claude without a tool call, so the guard hook can't see it. They stay
// here, not in host/claude-code.mjs (which checks them, and adds the missing ones after the owner's yes), because
// this file may import nothing.
export const DENY_RULES = ['Read(//**/.env)', 'Read(//**/.env.*)', 'Read(~/.ssh/doorway_ed25519)'];
export const KEYCHAIN_ACCOUNT = 'doorway-cli';
// The programs the plugin runs (ssh, ssh-keygen, rsync, the secret store's) are the system's own:
// PLATFORM.programs, in platform/.

export const VM_USER = 'dev';
export const VM_SOURCE_DIR = '/srv/app/source';
export const VM_DATA_DIR = '/srv/app/data';
// What a sync replaces or removes in VM_SOURCE_DIR goes to VM_TRASH_DIR/<UTC timestamp>/.
// doorway-trash-clean on the VM (vm-image) empties it as TRASH_KEPT says.
export const VM_TRASH_DIR = '/srv/app/trash';
export const TRASH_KEPT = 'kept for 7 days, or until the trash passes 2 GB';
export const VM_RESTART = 'sudo /usr/local/sbin/doorway-restart';
export const VM_HEALTH = 'curl -fsS http://127.0.0.1:8000/health';
// On a reviewed deploy, identify the web service invocation. A redirect or a different process cannot
// confirm this release. These are fixed commands, with no owner or model input.
const invocation = '/usr/bin/systemctl show doorway-app@web.service --property=InvocationID --value';
const stamp = `printf '\\nKC_WEB=%s\\n' "$(${invocation})"`;
export const REVIEW_RESTART = VM_RESTART + ' && ' + stamp;
export const REVIEW_HEALTH = `code=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:8000/health) && [ "$code" = 200 ] && ${stamp}`;

export const SIZES = { small: 't3.small', medium: 't3.medium', large: 't3.large' };
export const DISK_SIZES = [20, 50, 100];                     // GB of data disk; it grows later on the dashboard, never shrinks
export const SUBDOMAIN_RE = /^(?!.*--)[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
export const LABEL_RE = /^[A-Za-z0-9_ .@-]{1,60}$/;          // the checker's [\w .@-], ASCII only

export function paths(home = os.homedir()) {
  const doorway = path.join(home, FILES_DIR);
  return {
    home,
    sshDir: path.join(home, '.ssh'),
    key: path.join(home, '.ssh', 'doorway_ed25519'),
    pub: path.join(home, '.ssh', 'doorway_ed25519.pub'),
    doorway,
    hosts: path.join(doorway, 'hosts.json'),
    sshConfig: path.join(doorway, 'ssh_config'),
    knownHosts: path.join(doorway, 'known_hosts'),
    claudeSettings: path.join(home, '.claude', 'settings.json'),   // for the deny-rule check and the add after the owner's yes
  };
}

export function alias(subdomain) {
  return `${SETTINGS.ssh_alias_prefix}${subdomain}`;
}

// A second name for the same Host block, or null: for a build that moved its files (MOVED_FROM), the name its ssh
// aliases had before 0.9.0, so commands written then keep working with the new -F file.
export function oldAlias(subdomain) {
  return SETTINGS.ssh_alias_also ? `${SETTINGS.ssh_alias_also}${subdomain}` : null;
}

export function dashboardFor(appId) {
  return appId ? `${DASHBOARD_URL}?app=${encodeURIComponent(appId)}` : DASHBOARD_URL;
}
