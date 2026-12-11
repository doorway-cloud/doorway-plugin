// cli-plugin/plugin/lib/laptops.mjs
// This laptop's entry in GET /v1/me and the two date rules the backend uses.
// Dates are UTC "YYYY-MM-DD" strings and are compared as text:
//   - a key works while expires > today;
//   - `doorway login` re-seals a key when expires <= today + RENEW_DAYS.
// So "renewal due" is today < expires <= today + 7, and "expired" is expires <= today.

import { CLI } from './constants.mjs';

export const RENEW_DAYS = 7;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;

export const todayUtc = (now = new Date()) => now.toISOString().slice(0, 10);

export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// 'ok', 'renewal_due', 'expired', or null when the date isn't a date.
export function keyState(expires, today) {
  if (typeof expires !== 'string' || !DAY_RE.test(expires)) return null;
  if (expires <= today) return 'expired';
  return expires <= addDays(today, RENEW_DAYS) ? 'renewal_due' : 'ok';
}

export const daysLeft = (expires, today) => Math.round((Date.parse(`${expires}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);

export function thisLaptop(me, fingerprint) {
  return (fingerprint && (me?.laptops || []).find(l => l.fingerprint === fingerprint)) || null;
}

// The one warning line for whoami, apps and ssh-config, or null.
export function warning(laptop, today) {
  const state = laptop && keyState(laptop.expires, today);
  if (state === 'renewal_due') return `This laptop's approval ends on ${laptop.expires}. Run ${CLI} login to renew.`;
  if (state === 'expired') return `This laptop's approval ended on ${laptop.expires}. Run ${CLI} login.`;
  return null;
}
