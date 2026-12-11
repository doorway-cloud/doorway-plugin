// cli-plugin/plugin/lib/tools/login.mjs
// doorway_login: sign this laptop in and approve its SSH key. Its sign-in in progress (pending, starting) and the
// renewal offered once live here, one set per MCP server process; the credential itself is index.mjs's.

import { ApiError } from '../api.mjs';
import { updateNotice } from '../checks.mjs';
import { HOST } from '../host/index.mjs';
import { outsideCall, timeLeft } from '../host/limit.mjs';
import { keyState } from '../laptops.mjs';
import * as login from '../loginProtocol.mjs';
import { TOOL_NAMES } from '../tool-names.mjs';
import { recoveryOf, schema } from './shared.mjs';

// How long a doorway_login call waits for the approval. More than the maximum means the maximum; any other value outside
// these (0, a negative number, null, text) means the default, so a call never returns at once and Claude never calls in
// a fast loop.
const LOGIN_WAIT = { min: 10, max: HOST.waits.login.max, default: HOST.waits.login.default };
const loginWait = s => (Number.isFinite(s) && s >= LOGIN_WAIT.min ? Math.min(LOGIN_WAIT.max, s) : LOGIN_WAIT.default);
// In a call that has a limit (host/limit.mjs), the wait leaves this much for what comes after it: asking Doorway
// whether the approval landed.
const AFTER_WAIT_MS = 10000;

// What a waiting doorway_login call says when the owner declined, 10 minutes passed with no approval, or the exchange
// failed: the next call opens a new page with a new code, so it sends Claude back to doorway_login. The listener's own
// timeout text ends "; run <cli> login again", which is for the terminal and is left out.
export const loginFailed = error => new Error(`The sign-in didn't finish (${String(error?.message || error).replace(/; run .* login again$/, '')}). ` +
  'Call doorway_login again: it opens a new page with a new code.');

// The "next" of a waiting_for_approval result. Its words END THE TURN on purpose: measured December 8, 2026 with the
// real Claude Code, "say it straight away, then call doorway_login again" made Opus and Sonnet call again without
// showing the code (0 of 26 runs), so the owner never saw it; ending the turn showed it on every model (16 of 16).
export const NEXT_OPENED = 'Write tell_the_owner to the owner word for word as your reply, add the sentence \'Tell me when the page says it is approved.\', and end your turn: call no tool now. When the owner replies, call doorway_login again.';
export const NEXT_STILL_WAITING = 'The approval has not come yet. Write that to the owner in one sentence, then tell_the_owner again word for word and the sentence \'Tell me when the page says it is approved.\', and end your turn: call no tool now. When the owner replies, call doorway_login again.';

export const LOGIN = { name: TOOL_NAMES[0], title: 'Sign in to Doorway',
  description: 'Sign this laptop in to Doorway and approve its SSH key. If needed it opens one page in the browser, where the owner checks the device name and key fingerprint, types the code shown here and approves. If the owner is new to Doorway, the page first asks them to continue with Google and make a passkey. The page asks for a passkey only if this laptop is new or its approval is running out. Any call that opens a page (the first, or a later one after a decline or after 10 minutes) returns waiting_for_approval at once, with page_opened: true and the code the page asks for: write that result\'s tell_the_owner to the owner word for word as your reply, add \'Tell me when the page says it is approved.\', and end your turn without calling a tool, because the owner cannot finish the page without the code and does not see tool results. When the owner replies, call doorway_login again: it waits for the approval. It returns status signed_in, or waiting_for_approval again: do what that result\'s next says. If doorway_login fails with "The sign-in didn\'t finish" (declined, timed out, or the exchange failed), tell the owner in one line and call doorway_login again (never the terminal command): that call returns page_opened with a new code. With any other failure, tell the owner and don\'t call it again. A signed_in result with renewal means the key works but its approval ends soon and the page is open to renew it: tell the owner renewal.tell_the_owner in one line and carry on without waiting. ' +
    (HOST.words.loginDenyRules ? `${HOST.words.loginDenyRules} ` : '') +
    `A result with ${HOST.words.loginNotices || 'update, files_moved or claude_code'}: tell the owner its tell_the_owner in one line each.`,
  // add_deny_rules only where the AI tool has deny rules the plugin can add (HOST.denyRules.add: Claude Code).
  inputSchema: schema({ wait_seconds: { type: 'integer', minimum: LOGIN_WAIT.min, maximum: LOGIN_WAIT.max, description: `How long a call waits for the approval, ${LOGIN_WAIT.min} to ${LOGIN_WAIT.max} seconds (default ${LOGIN_WAIT.default}; more than ${LOGIN_WAIT.max} means ${LOGIN_WAIT.max}, and any other value ${LOGIN_WAIT.default}). A call that opens a page never waits.` },
    ...(HOST.denyRules.add ? { add_deny_rules: { type: 'boolean', description: HOST.words.addDenyRules } } : {}) }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } };

// The MCP client this server process talks to, as its initialize named it (mcp.mjs calls noteClient). One client per
// process, so it is kept here rather than passed through every tool.
let client = null;
export function noteClient(info) {
  client = info && typeof info === 'object' ? { name: info.name, version: info.version } : null;
}
const VERSION_RE = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;
const versionOf = v => (typeof v === 'string' && VERSION_RE.test(v) ? v.split('.').map(Number) : null);
const older = (a, b) => { const k = a.findIndex((n, i) => n !== b[i]); return k >= 0 && a[k] < b[k]; };
// { claude_code: { tell_the_owner } } when the client is this AI tool by its exact name and its version, plain
// x.y.z, is older than the one whose guard hook blocks a call when the hook fails; {} otherwise. It never refuses.
export function clientNotice(c = client, from = HOST.guardBlocksFrom) {
  if (!from || !c || c.name !== from.client) return {};
  const have = versionOf(c.version), need = versionOf(from.version);
  if (!have || !need || !older(have, need)) return {};
  return { claude_code: { tell_the_owner: `This ${HOST.name} (${have.join('.')}) is older than ${from.version}, so Doorway's guard can't block a call ` +
    `when the guard itself fails. Update ${HOST.name}, then start a new ${HOST.name} session.` } };
}

// What the page itself does (approve.js): it asks for a passkey only when it has to, so the sentence says when.
// A new person first signs in with Google and makes a passkey (approve.js sends them to the sign-in page, then to
// "create your passkey"); the plugin can't tell a new person before the page, so the sentence says "if".
const PASSKEY_WHEN = ' If you are new to Doorway, the page first asks you to continue with Google and make a passkey.' +
  ' The page asks for your passkey only if this laptop is new or its approval is running out.';
const typeTheCode = code => (code ? `type the code ${code}, then approve` : 'then approve');
const VMS_FAILED = "Some of the owner's VMs didn't get the new access list yet. doorway_status copies it again if a VM refuses this laptop's key.";

// ctx (index.mjs): the deps it uses, the API client, and the credential's getter and setter.
export function loginTool(ctx) {
  const { keychain, paths, apiBase, openUrl, ensureKey, deviceName, sleep, today, api, getCredential, setCredential } = ctx;
  let pending = null;             // one sign-in in progress per MCP server process (a first sign-in or a renewal)
  let starting = null;            // the start of a sign-in, while a call is opening its page
  let renewalOffered = false;     // the renewal page opens at most once per MCP server process
  // What doorway_login adds to its answers: once the backend has answered /v1/me, an update the plugin needs, and, on
  // a signed_in answer only (so the question comes once the page is done), the deny rules missing from the AI tool's
  // settings.
  const loginNotices = (me, signedIn) => ({ ...recoveryOf(me), ...updateNotice(me), ...(signedIn ? HOST.denyRules.notice(HOST.denyRules.file(paths)) : {}), ...clientNotice() });

  async function signedIn(fingerprint) {
    if (!(await getCredential())) return null;
    try {
      const me = await api.me();
      const laptop = (me.laptops || []).find(l => l.fingerprint === fingerprint && String(l.expires) > today());
      return laptop ? { me, laptop } : { me, laptop: null };
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { setCredential(null); return null; }
      throw e;
    }
  }

  // Start a sign-in, open the approval page and redeem the one-time code in the background.
  async function startFlow(label, key, { renewal = false } = {}) {
    const { verifier, challenge } = login.pkce();
    const state = login.newState();
    const listener = await login.listen(state);
    const { loginId, approveUrl, confirmCode } = await login.start({ base: apiBase, deviceName: label, publicKey: key.publicKey, fingerprint: key.fingerprint, challenge, redirectUri: listener.redirectUri, state })
      .catch(e => { listener.close(); throw e; });
    const flow = { approveUrl, confirmCode, listener, renewal, failed: false, finished: false };
    // Redeem the one-time code as soon as the browser comes back, even if no
    // tool call is waiting at that moment: the code lives 30 seconds.
    // Outside this call: the exchange happens whenever the browser comes back, maybe after this call has answered,
    // so this call's time limit (host/limit.mjs) must not cut it short.
    flow.done = outsideCall(() => listener.result.then(async ({ code }) => {
      const { saved, vmsFailed } = await login.exchange({ base: apiBase, loginId, code, verifier });
      // A failure on this laptop after the owner approved: a new page wouldn't help, so it is told as it is.
      await keychain.save(saved).catch(e => { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { local: true }); });
      setCredential(saved.credential);
      flow.finished = true;
      flow.vmsFailed = vmsFailed;
      return { saved, vmsFailed };
    }));
    flow.done.catch(e => { flow.failed = true; flow.error = e; });
    pending = flow;
    await openUrl(approveUrl).catch(() => {});
    return flow;
  }

  // add_deny_rules: true (only where HOST.denyRules.add exists; ignored elsewhere) first adds the missing deny rules
  // to the AI tool's settings, then signs in as usual; its result carries what the add did. A by-hand line rides only
  // on a signed_in result (the next signed_in brings it anyway); the line that rules were added rides on any result,
  // and on a failed sign-in it ends the failure's message, so the owner hears it once whatever happens.
  async function doorway_login({ add_deny_rules, ...args } = {}) {
    const added = add_deny_rules === true && HOST.denyRules.add ? HOST.denyRules.add(HOST.denyRules.file(paths)) : {};
    let result;
    try { result = await signIn(args); } catch (e) {
      if (added.deny_rules_added && e instanceof Error) e.message = `${e.message} ${added.deny_rules_added.tell_the_owner}`;
      throw e;
    }
    return { ...result, ...(result.status === 'signed_in' ? added : added.deny_rules_added ? { deny_rules_added: added.deny_rules_added } : {}) };
  }

  async function signIn({ wait_seconds = LOGIN_WAIT.default } = {}) {
    const label = await deviceName();
    const key = await ensureKey(paths, label);
    const now = await signedIn(key.fingerprint);
    if (now?.laptop) {
      // A sign-in the owner approved between two calls: its note about the VMs still reaches the owner.
      const missed = pending?.finished && pending.vmsFailed?.length ? { note: VMS_FAILED } : {};
      // Keep only a renewal the owner may still approve; drop a stale or settled sign-in.
      if (pending && (!pending.renewal || pending.finished || pending.failed)) { pending.listener.close(); pending = null; }
      const result = { status: 'signed_in', email: now.me.email, device: now.laptop.label, fingerprint: key.fingerprint, key_expires: now.laptop.expires, ...missed, ...loginNotices(now.me, true) };
      if (renewalOffered || keyState(now.laptop.expires, today()) !== 'renewal_due') return result;
      renewalOffered = true;        // once per process, even if this renewal fails or is never approved
      let flow;
      try { flow = await startFlow(label, key, { renewal: true }); } catch { return result; }   // the key still works
      return { ...result, renewal: { key_expires: now.laptop.expires, approve_url: flow.approveUrl, ...(flow.confirmCode ? { confirm_code: flow.confirmCode } : {}),
        tell_the_owner: `This laptop's approval ends on ${now.laptop.expires}. The approval page is open in the browser to renew it: check the device name "${label}" and fingerprint ${key.fingerprint}, ${typeTheCode(flow.confirmCode)} with your passkey. The deploy carries on meanwhile.` } };
    }
    // A call that opens a page returns at once (page_opened): the page asks for the code as soon as it opens, so the
    // owner must see it now, not after this call has waited. That is the first call, or a later one once the last
    // sign-in failed (declined, or no approval within 10 minutes). The code goes only into this result, never into a
    // log or a progress message. Two calls at the same moment open one page: the second waits on the first's.
    // A failure on this laptop after the owner approved, while no call waited (saving the sign-in in the keychain): it
    // is told once, here, before any new page opens, since a new page would only fail the same way.
    if (pending?.failed && pending.error?.local) {
      const { error } = pending;
      pending.listener.close();
      pending = null;
      throw error;
    }
    let flow, opened = false;
    if (pending && !pending.failed) flow = pending;
    else if (starting) flow = await starting;
    else {
      opened = true;
      starting = startFlow(label, key);
      try { flow = await starting; } finally { starting = null; }
    }
    const waiting = () => ({ status: 'waiting_for_approval', ...(opened ? { page_opened: true } : {}), device: label, fingerprint: key.fingerprint, approve_url: flow.approveUrl,
      ...(flow.confirmCode ? { confirm_code: flow.confirmCode } : {}),
      tell_the_owner: `In the browser page, check the device name "${label}" and fingerprint ${key.fingerprint}, ${typeTheCode(flow.confirmCode)}.${PASSKEY_WHEN}`,
      next: opened ? NEXT_OPENED : NEXT_STILL_WAITING,
      ...loginNotices(now?.me, false) });
    if (opened) return waiting();
    const wait = Math.min(loginWait(wait_seconds) * 1000, Math.max(0, timeLeft() - AFTER_WAIT_MS));
    const outcome = await Promise.race([flow.done.then(done => done, error => ({ error })), sleep(wait).then(() => null)]);
    if (!outcome) return waiting();
    if (pending === flow) pending = null;
    // Declined, no approval within 10 minutes, or the exchange failed while this call waited: the next call opens a
    // new page with a new code, so the message sends Claude back to doorway_login, never to the terminal command. A
    // local failure (saving the sign-in in the keychain) is thrown as it is: another page would only fail the same way.
    if (outcome.error) throw outcome.error?.local ? outcome.error : loginFailed(outcome.error);
    const after = await signedIn(key.fingerprint);
    return { status: 'signed_in', email: after?.me?.email || outcome.saved.email, device: label, fingerprint: key.fingerprint, key_expires: after?.laptop?.expires || null,
      ...(outcome.vmsFailed.length ? { note: VMS_FAILED } : {}),
      ...loginNotices(after?.me, true) };
  }

  return { doorway_login, close: () => { pending?.listener?.close(); } };
}
