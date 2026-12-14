// cli-plugin/plugin/skills/deploy-steps/doorway-identity.mjs
// Copy into an app to learn who is visiting. Node 22+, no dependencies.
//
// Doorway's gate signs every visitor in, then sends the app a short-lived note:
// the header Doorway-Identity holds an ES256 JWT {iss, aud, sub, email, iat, exp}
// with a kid. The public keys are at https://<app host>/__doorway/jwks.json.
//
// Settings (in the Procfile's web line):
//   DOORWAY_APP_HOST  the app's host: its address without https://. Required on the VM.
//   DOORWAY_ISSUER    defaults to https://signin.kottoncloud.ai
// With DOORWAY_APP_HOST unset (running on a laptop), every request is the one
// local visitor, unless it carries a note, which then means the setting is missing.

import crypto from 'node:crypto';

const HOST = process.env.DOORWAY_APP_HOST || '';
const ISSUER = process.env.DOORWAY_ISSUER || 'https://signin.kottoncloud.ai';
const JWKS_URL = process.env.DOORWAY_JWKS_URL || (HOST ? `https://${HOST}/__doorway/jwks.json` : '');
const LOCAL = Object.freeze({ sub: 'local', email: 'you@localhost', local: true });
const SKEW = 30;                       // seconds of clock difference allowed

let keys = new Map();
let fetchedAt = 0;
let inflight = null;

// Fetch the JWKS at most once per minAgeMs; concurrent callers share one fetch.
function refreshKeys(minAgeMs) {
  if (inflight) return inflight;
  if (Date.now() - fetchedAt < minAgeMs) return Promise.resolve();
  fetchedAt = Date.now();
  inflight = (async () => {
    const res = await fetch(JWKS_URL, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (!res.ok) throw new Error(`JWKS returned ${res.status}`);
    const { keys: list = [] } = await res.json();
    const next = new Map();
    for (const jwk of list) {
      if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.kid !== 'string') continue;
      next.set(jwk.kid, crypto.createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, format: 'jwk' }));
    }
    keys = next;
  })().finally(() => { inflight = null; });
  return inflight;
}

const json = part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

// Returns {sub, email} for a verified visitor, LOCAL on a laptop, or null.
export async function visitor(req) {
  const note = req.headers['doorway-identity'];
  if (!HOST) return note ? null : LOCAL;
  if (typeof note !== 'string' || note.length > 4096) return null;
  const [h, p, s] = note.split('.');
  if (!h || !p || !s) return null;
  let header, claims;
  try { header = json(h); claims = json(p); } catch { return null; }
  if (header.alg !== 'ES256' || typeof header.kid !== 'string') return null;
  try {
    await refreshKeys(keys.has(header.kid) ? 10 * 60_000 : 30_000);   // a new kid: refetch, at most every 30 s
  } catch { /* keep the keys we have */ }
  const key = keys.get(header.kid);
  if (!key) return null;
  const signed = crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!signed || claims.iss !== ISSUER || !aud.includes(HOST)) return null;
  if (typeof claims.exp !== 'number' || claims.exp + SKEW < now || typeof claims.iat !== 'number' || claims.iat - SKEW > now) return null;
  if (typeof claims.sub !== 'string' || !claims.sub) return null;
  return { sub: claims.sub, email: typeof claims.email === 'string' ? claims.email : '' };
}
