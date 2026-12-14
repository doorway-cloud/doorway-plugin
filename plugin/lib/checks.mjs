// cli-plugin/plugin/lib/checks.mjs
// Checks at first use, each with one plain line for the owner:
// - systemProblem: a system the beta supports (platform/), Node.js 22 or newer, and that system's own programs.
// - denyRulesNotice: the deny rules the owner keeps in the AI tool's own settings (HOST.denyRules, in host/; in Claude
//   Code the plugin adds them after the owner's yes).
// - updateNotice: the backend's oldest supported plugin version, from GET /v1/me (plugin_min_version).

import fs from 'node:fs';
import { OPEN_SYSTEMS, VERSION } from './constants.mjs';
import { HOST } from './host/index.mjs';
import { platformFor, refusal } from './platform/index.mjs';

const present = file => { try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; } };

// The first problem as one line, or null when this computer can run Doorway. platform is a process.platform id
// (or, for a test, a system layer object). A system runs only when its layer supports it and this build's settings
// name its key (open, OPEN_SYSTEMS): the build decides when a system opens, not the code. A system without a
// file of its own has no key and is always refused.
export function systemProblem({ platform = process.platform, node = process.versions.node, exists = present, open = OPEN_SYSTEMS } = {}) {
  const system = typeof platform === 'string' ? platformFor(platform) : platform;
  if (!system.supported || !system.key || !open.includes(system.key)) return refusal(system, open);
  // A place inside an open system where Doorway doesn't run yet (WSL inside Linux): the layer's own line.
  const notHere = system.notHere ? system.notHere() : null;
  if (notHere) return notHere;
  const major = Number(/^v?(\d+)\./.exec(String(node))?.[1]);
  if (!(major >= 22)) {
    const version = Number.isFinite(major) ? String(node).replace(/^v?/, 'v') : 'an unknown version';
    if (system.key === 'mac') return `Doorway needs Node.js 22 or newer. This plugin started with ${version}. Start your coding app with Node.js 22 or newer, then retry. Your terminal may use a different version.`;
    return `Doorway needs Node.js 22 or newer; ${system.here} has ${version}. Install a newer one from nodejs.org.`;
  }
  for (const { file, missing } of system.requirements) if (!exists(file)) return missing;
  return null;
}

// The deny rules missing from the owner's settings file, and the notice for a tool result: the AI tool's own (host/).
export const missingDenyRules = file => HOST.denyRules.missing(file);
export const denyRulesNotice = file => HOST.denyRules.notice(file);

// Versions are MAJOR.MINOR.PATCH, and a team build's end in a hyphen and its environment's name (lowercase
// letters). The ending is ignored: 0.9.0-<name> and 0.9.0 are the same version. null for anything else.
export function parseVersion(v) {
  const m = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})(-[a-z]{1,20})?$/.exec(String(v ?? ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// < 0 when a is older than b, 0 when the same, > 0 when newer; null when either isn't a version.
export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

// { update: { this_version, oldest_supported, tell_the_owner } } when the backend's plugin_min_version is newer than
// this plugin; {} when the field is missing, isn't a version, or this plugin is new enough.
export function updateNotice(me, version = VERSION) {
  const min = me?.plugin_min_version;
  if (typeof min !== 'string' || !((compareVersions(version, min) ?? 0) < 0)) return {};
  return { update: { this_version: version, oldest_supported: min, tell_the_owner: HOST.updateLine(version, min) } };
}
