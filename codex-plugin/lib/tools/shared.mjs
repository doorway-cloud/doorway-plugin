// cli-plugin/plugin/lib/tools/shared.mjs
// What more than one of the plugin's MCP tools uses: the input schema, an app's subdomain or id, the recovery field,
// and the size table's prices.

import { BRAND, APPS_DOMAINS } from '../constants.mjs';
import { HOST } from '../host/index.mjs';
import { recoveryLine } from '../recovery.mjs';

// Change size (0.7.0): what each size and data disk costs a month, from the backend's one table
// (GET /v1/sizes). An owner changes an app's size later only on the dashboard, under Change size: no tool here does.
export const SIZE_NAMES = { small: 'Small', medium: 'Medium', large: 'Large' };
export const SIZE_CHANGES = `Its size and disk can change later on the ${BRAND} dashboard, under Change size: memory up or down, the disk only bigger.`;
const cents = usd => Math.round(Number(usd) * 100);
const money = c => `$${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`;

export const visibility = app => ({
  ...(app.visibility === 'private' || app.visibility === 'google_signup' ? { visibility: app.visibility } : {}),
  ...(typeof app.signup_suspended === 'boolean' ? { signup_suspended: app.signup_suspended } : {}),
});

const charge = n => typeof n === 'number' && n >= 0 && Number.isSafeInteger(cents(n));
function validPrices(table) {
  if (!Array.isArray(table?.sizes) || !Array.isArray(table.disks) || !charge(table.fixed_usd_month)) return false;
  const valid = (rows, field, keyOk) => rows.every(row => row && keyOk(row[field]) && charge(row.usd_month))
    && new Set(rows.map(row => row[field])).size === rows.length;
  return valid(table.sizes, 'size', size => Object.hasOwn(SIZE_NAMES, size))
    && table.sizes.every(s => Number.isFinite(s.memory_gib) && s.memory_gib > 0)
    && valid(table.disks, 'disk_gb', gb => Number.isInteger(gb) && gb > 0);
}

// { usd_month, text } for an app of this size and disk, or null without the table.
export function costOf(table, size, disk) {
  if (!validPrices(table)) return null;
  const s = table.sizes.find(x => x.size === size), d = table.disks.find(x => x.disk_gb === disk);
  if (!s || !d) return null;
  const server = cents(s.usd_month), drive = cents(d.usd_month), fixed = cents(table.fixed_usd_month);
  return { usd_month: (server + drive + fixed) / 100,
    text: `${money(server + drive + fixed)} a month: ${money(server)} for the ${SIZE_NAMES[size]} server (${s.memory_gib} GB memory), ` +
      `${money(drive)} for the ${disk} GB data disk and ${money(fixed)} for the system disk, address and monitoring. Traffic is extra.` };
}

// The recovery field of a tool result (step 4, part 4f), from a /v1/me answer; {} when there is none.
export function recoveryOf(me) {
  const line = recoveryLine(me);
  return line ? { recovery: { state: me.recovery.state, tell_the_owner: line } } : {};
}

export const schema = (properties = {}, required = []) => (HOST.requireProjectDir && Object.hasOwn(properties, 'project_dir')
  ? projectDirRequired(properties, required) : { type: 'object', properties, required, additionalProperties: false });
// Where the AI tool gives the engine no folder (HOST.requireProjectDir: Codex), project_dir is required and says so, so two
// sessions' calls never share an arguments hash (guardmark.mjs). The Claude Code package never comes here.
function projectDirRequired(properties, required) {
  return { type: 'object', properties: { ...properties, project_dir: { type: 'string', description: HOST.words.projectDirDefault } },
    required: [...required.filter(r => r !== 'project_dir'), 'project_dir'], additionalProperties: false };
}
// Keep single-domain builds on their original tool schemas.
export const domainInput = APPS_DOMAINS.length === 1 ? {} : {
  apps_domain: {
    type: 'string', enum: APPS_DOMAINS,
    description: `Optional for a new app. Default ${APPS_DOMAINS[0]}. Use the same domain in the inspected URL, approved plan and creation. Each subdomain is reserved across all domains. Existing apps keep their returned URL.`,
  },
};
export const target = { subdomain: { type: 'string', description: 'The app subdomain, for example expenses-maya' }, app_id: { type: 'string' } };
