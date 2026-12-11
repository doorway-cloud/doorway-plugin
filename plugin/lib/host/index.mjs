// cli-plugin/plugin/lib/host/index.mjs
// The AI tool this package runs in: HOST, chosen by HOST_ID (lib/host.json, fixed when the package is built).
// The engine knows four, Claude Code, Codex, Cowork and the desktop extension for the Claude desktop app's Chat tab, and each package answers only for the one it was built for: HOST_IDS
// and hostFor() name that one alone, so the Claude Code package sees the list it always had. The other tool is
// known only by the name its MCP client gives (otherHostFor), so a package started by the wrong tool can say so.

import { HOST_ID } from '../constants.mjs';
import { CLAUDE_CODE } from './claude-code.mjs';
import { CODEX } from './codex.mjs';
import { COWORK } from './cowork.mjs';
import { DESKTOP } from './desktop.mjs';

const KNOWN = Object.freeze({ 'claude-code': CLAUDE_CODE, codex: CODEX, cowork: COWORK, desktop: DESKTOP });
const HOSTS = Object.freeze({ [HOST_ID]: KNOWN[HOST_ID] });

export const HOST_IDS = Object.freeze(Object.keys(HOSTS));

export function hostFor(id) {
  if (!Object.hasOwn(HOSTS, id)) throw new Error(`This Doorway build doesn't know the AI tool ${String(JSON.stringify(id ?? null)).slice(0, 40)}.`);
  return HOSTS[id];
}

export const HOST = hostFor(HOST_ID);

// The name each tool's MCP client gives as clientInfo.name in initialize: Claude Code's is the one its guard notice
// already compares (claude-code.mjs), Codex's is in codex.mjs. The desktop extension's app gives no documented name, so
// that layer is known by none: a package started by it says nothing about another tool.
const CLIENTS = Object.freeze({ 'claude-code': CLAUDE_CODE.guardBlocksFrom.client, codex: CODEX.client });

// The other AI tool, when the client that started this server names itself by that tool's exact client name; null
// for this package's own tool and for any name the engine doesn't know (which changes nothing).
export function otherHostFor(clientName) {
  if (typeof clientName !== 'string') return null;
  const id = Object.keys(CLIENTS).find(k => CLIENTS[k] === clientName);
  // Cowork runs Claude Code on the computer (claude.com/docs/cowork/hipaa-setup), so the client that starts the Cowork
  // package may give Claude Code's name: there that names no other tool. Cowork's own name is not documented.
  if (HOST_ID === 'cowork' && id === 'claude-code') return null;
  return id && id !== HOST_ID ? KNOWN[id] : null;
}
