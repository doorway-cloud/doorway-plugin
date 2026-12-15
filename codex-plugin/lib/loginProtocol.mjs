// cli-plugin/plugin/lib/loginProtocol.mjs
// The laptop side of `doorway login`: a native-app sign-in in the style of
// RFC 8252 (loopback redirect on 127.0.0.1) with PKCE (RFC 7636, S256).
//
// The backend side is cli_login.py in the backend repo:
//
//   1. POST /v1/cli/logins  {device_name, ssh_public_key, code_challenge, code_challenge_method: "S256",
//                            redirect_uri: "http://127.0.0.1:<port>/callback", state}
//      -> 201 {login_id, approve_url, device_name, fingerprint, expires_in, confirm_code}
//      The CLI stops if the fingerprint isn't its own key's. confirm_code ("XXXX-XXXX") is shown
//      to the owner, who types it on the page: that way nobody approves a login someone else
//      started. An older backend sends none; a code that isn't in the expected format is dropped.
//   2. The browser opens /approve?login=<login_id>. The page signs the owner in if needed, shows
//      the device name and fingerprint, asks for the typed code and one passkey approval.
//   3. The page sends the browser to redirect_uri?code=<one-time>&state=<state>
//      (or ?error=<code>&state=<state>). The one-time code lives 30 seconds, so it is
//      redeemed as soon as it arrives.
//   4. POST /v1/cli/logins/<login_id>/token  {code, code_verifier}
//      -> 200 {token: "dwc_...", token_type, user_id, email, session_expires_at, laptop, generation,
//              vms_updated, vms_failed}
//      Only now does the backend save the newly sealed list and copy it to every VM. The token
//      is what the CLI later sends as "Authorization: Bearer <token>".
//   5. DELETE /v1/cli/session with the token signs this laptop out.
// Errors come back as {"error": {"code", "message"}}.

import crypto from 'node:crypto';
import http from 'node:http';
import { API_BASE, BRAND, CLI } from './constants.mjs';
import { HOST } from './host/index.mjs';
import { within } from './host/limit.mjs';
import { NO_CONNECTION, noAnswer, withHint } from './network-words.mjs';

export const ENDPOINTS = {
  start: '/v1/cli/logins',
  token: loginId => `/v1/cli/logins/${encodeURIComponent(loginId)}/token`,
  logout: '/v1/cli/session',               // DELETE, best effort
  approve: '/approve',                     // the one browser page
};
export const CALLBACK_PATH = '/callback';
// 8 characters without vowels, 0, 1 or look-alikes, with a hyphen in the middle.
export const CONFIRM_CODE_RE = /^[BCDFGHJKMNPQRSTVWXZ23456789]{4}-[BCDFGHJKMNPQRSTVWXZ23456789]{4}$/;
export const FLOW_SECONDS = 600;           // how long the CLI waits for the approval

export function pkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');   // 43 characters
  return { verifier, challenge: challengeFor(verifier), method: 'S256' };
}

export function challengeFor(verifier) {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new Error('bad PKCE verifier');
  return crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function newState() {
  return crypto.randomBytes(32).toString('base64url');            // 43 characters
}

// The backend's error body is {"error": {"code", "message"}}. Its messages are whole sentences, some
// over 200 characters (a recovery refusal is about 260), so one is kept whole up to MESSAGE_MAX and a
// longer one is cut after its last full sentence that fits, never in the middle of one.
export const MESSAGE_MAX = 1000;
export function errorOf(data) {
  const e = data && typeof data.error === 'object' && data.error ? data.error : {};
  return { code: String(e.code || '').slice(0, 60), message: wholeSentences(String(e.message || ''), MESSAGE_MAX) };
}

function wholeSentences(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > 0 ? cut.slice(0, end + 1) : `${cut.slice(0, max - 1)}…`;
}

function same(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const PAGE = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:16px system-ui;margin:3rem">${text}</body>`;

// Listen on 127.0.0.1 only, on a port the OS picks. Resolves once with
// {code} or rejects with the page's error. Anything else gets a 404.
export async function listen(state, { timeoutMs = FLOW_SECONDS * 1000, completion } = {}) {
  let settle;
  const result = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  let done = false;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const hostOk = req.headers.host === `127.0.0.1:${server.address().port}`;
    if (done || req.method !== 'GET' || url.pathname !== CALLBACK_PATH || !hostOk) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Referrer-Policy': 'no-referrer' };
    if (!same(url.searchParams.get('state') || '', state)) {
      // Where the package gives the owner no command in a terminal, the page names none (HOST.terminalCommand).
      res.writeHead(400, headers).end(PAGE(BRAND, HOST.terminalCommand ? `This sign-in link is not for this terminal. Start again with ${CLI} login.`
        : `This sign-in link is not the one this computer is waiting for. Ask your AI tool to sign in to ${BRAND} again.`));
      return;
    }
    done = true;
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    if (error || !code) {
      res.writeHead(200, headers).end(PAGE(BRAND, 'Sign-in was not approved. You can close this tab.'));
      const failure = new Error(`the approval page returned ${String(error || 'no code').slice(0, 60)}`);
      if (error === 'access_denied') failure.declined = true;
      settle.reject(failure);
    } else {
      // Redeem first, then complete the already-open response. Never put the code in the HTML.
      settle.resolve({ code });
      const page = text => res.writeHead(200, headers).end(PAGE(BRAND, text));
      if (!completion) return page(`Approval received. Return to ${HOST.terminalCommand ? 'your terminal' : HOST.name} to check sign-in.`);
      let timer;
      const outcome = await Promise.race([completion, new Promise(resolve => {
        timer = setTimeout(() => resolve('waiting'), 15_000);
      })]);
      clearTimeout(timer);
      if (res.destroyed) return;
      if (outcome === 'saved') {
        const next = HOST.id === 'codex' ? 'Return to the same Codex chat and reply <strong>approved</strong>.' :
          HOST.continuesAfterApproval ? 'Return to Claude Code. If it’s still waiting, reply <strong>approved</strong>.' :
          'Return to your chat and reply <strong>approved</strong>.';
        return page(`<strong>You’re signed in.</strong><p>${next}</p>`);
      }
      if (outcome === 'renewed') return page('This laptop’s approval was renewed. You can close this tab.');
      if (outcome === 'local') return page('This computer couldn’t save the sign-in. Return to your chat to check local access.');
      if (outcome === 'waiting') return page('Finishing sign-in. Return to your chat and ask it to check sign-in.');
      return page('Sign-in didn’t finish. Return to your chat to try again.');
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const timer = setTimeout(() => settle.reject(new Error(`no approval within 10 minutes; run ${CLI} login again`)), timeoutMs);
  timer.unref();
  const close = () => { clearTimeout(timer); server.close(); };
  result.then(close, close);
  return { port: server.address().port, redirectUri: `http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`, result, close };
}

// A redirect is never followed, as in api.mjs: the key, the PKCE verifier and the one-time code go to Doorway's own
// address or nowhere. fetch then fails with "fetch failed" and the redirect as its cause, which is said plainly.
export const REDIRECT_REFUSED = 'the sign-in service answered with a redirect, which Doorway never follows; stopping';
async function post(base, path, body, host = HOST) {
  const ms = within(20000);                           // 20 seconds, or what is left of a call that has a limit
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ms),
    redirect: 'error',
  }).catch(e => {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw Object.assign(new Error(withHint(noAnswer(ms), host, base), { cause: e }), { name: 'TimeoutError' });
    if (e instanceof TypeError && e.message === 'fetch failed') {
      if (/redirect/i.test(String(e.cause?.message))) throw new Error(REDIRECT_REFUSED);
      e.message = withHint(NO_CONNECTION, host, base);       // a lost connection keeps its type; "fetch failed" is no sentence for an owner
    }
    throw e;
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const { code, message } = errorOf(data);
    // A 403 that is not Doorway's own JSON error (no code, no message): something in between refused it (the host's hint).
    const blocked = res.status === 403 && !code && !message ? withHint('', host, base) : '';
    if (blocked) { const e = new Error(`HTTP 403. ${blocked}`); e.status = 403; e.code = ''; throw e; }
    const err = new Error(`${message || 'the sign-in service refused'} (${res.status}${code ? ' ' + code : ''})`);
    err.status = res.status;
    err.code = code;
    throw err;
  }
  return data;
}

// The code the owner types on the page, or null when it is missing or not in the format.
export const confirmCodeOf = data => (typeof data?.confirm_code === 'string' && CONFIRM_CODE_RE.test(data.confirm_code) ? data.confirm_code : null);

// Step 1. Returns {loginId, approveUrl, confirmCode, expiresIn}. Stops if the backend saw a different key.
export async function start({ base = API_BASE, deviceName, publicKey, fingerprint, challenge, redirectUri, state, host = HOST }) {
  const data = await post(base, ENDPOINTS.start, {
    device_name: deviceName, ssh_public_key: publicKey,
    code_challenge: challenge, code_challenge_method: 'S256', redirect_uri: redirectUri, state,
  }, host);
  if (typeof data.login_id !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(data.login_id)) throw new Error('the sign-in service sent no login id');
  if (data.fingerprint !== fingerprint) throw new Error('the sign-in service saw a different SSH key than this laptop has; stopping');
  // Only ever open a page on Doorway's own host, whatever the response says.
  const approveUrl = new URL(ENDPOINTS.approve, base);
  approveUrl.searchParams.set('login', data.login_id);
  // Restore a missed sign-in message only while both the service and this listener say it is valid.
  const expiresIn = Number.isFinite(data.expires_in) ? Math.min(data.expires_in, FLOW_SECONDS) : 0;
  return { loginId: data.login_id, approveUrl: approveUrl.toString(), confirmCode: confirmCodeOf(data), expiresIn };
}

// Step 4. Returns {saved, vmsFailed}. saved is all the keychain keeps: {credential, expires_at, user_id, email}.
// vmsFailed names the VMs whose copy of the list failed; logging in again, or doorway_status, copies it again.
export async function exchange({ base = API_BASE, loginId, code, verifier, host = HOST }) {
  const data = await post(base, ENDPOINTS.token(loginId), { code, code_verifier: verifier }, host);
  if (typeof data.token !== 'string' || !/^dwc_[A-Za-z0-9_-]{16,256}$/.test(data.token)) throw new Error('the sign-in service sent no token');
  const vmsFailed = Array.isArray(data.vms_failed) ? data.vms_failed.filter(v => typeof v === 'string').slice(0, 50) : [];
  return { saved: { credential: data.token, expires_at: data.session_expires_at ?? null, user_id: data.user_id ?? null, email: data.email ?? null }, vmsFailed };
}

export async function logout({ base = API_BASE, credential }) {
  try {
    await fetch(base + ENDPOINTS.logout, { method: 'DELETE', headers: { Authorization: `Bearer ${credential}` }, signal: AbortSignal.timeout(10000), redirect: 'error' });
  } catch { /* best effort: the keychain item is removed either way */ }
}
