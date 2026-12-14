// cli-plugin/plugin/lib/recovery.mjs
// The recovery notice from GET /v1/me (step 4, part 4f). /v1/me carries
//   recovery: {"state": "pending" | "held", "runs_after": "<ISO time>"}
// while someone has asked to recover the account with a new passkey, and leaves it out
// when there is none. Every CLI command and MCP tool result shows the one line below.

import { BRAND, CLI } from './constants.mjs';
import { HOST } from './host/index.mjs';

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

// "2026-11-15 10:00 UTC" for an ISO time from the backend, or null when it isn't one.
// The day is written as the laptop dates are; the time is cut to the minute, never rounded up.
export function readableTime(iso) {
  if (typeof iso !== 'string' || !ISO_RE.test(iso)) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const [day, time] = new Date(t).toISOString().split('T');
  return `${day} ${time.slice(0, 5)} UTC`;
}

// The one line for a recovery in /v1/me, or null when there is none.
// host is the AI tool's layer; only one that gives the owner the command in a terminal names it.
export function recoveryLine(me, host = HOST) {
  const r = me?.recovery;
  if (r?.state === 'held') return `A recovery of this ${BRAND} account is on hold by the ${BRAND} team.`;
  if (r?.state !== 'pending') return null;
  // Nothing runs by itself when the wait ends: a Doorway admin checks the request, then starts it (option C).
  const when = readableTime(r.runs_after);
  return `Someone asked to recover this ${BRAND} account with a new passkey. If that wasn't you, cancel it now: ` +
    (host.terminalCommand ? `run ${CLI} recovery cancel, or use your old passkey on the dashboard. ` : 'use your old passkey on the dashboard. ') +
    (when ? `It can go ahead after ${when}, once the ${BRAND} team has checked it.` : `It can go ahead only once the ${BRAND} team has checked it.`);
}
