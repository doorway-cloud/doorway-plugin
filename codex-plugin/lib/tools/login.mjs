// cli-plugin/plugin/lib/tools/login.mjs
// doorway_login: sign this laptop in and approve its SSH key. Its sign-in in progress (pending, starting) and the
// renewal offered once live here, one set per MCP server process; the credential itself is index.mjs's.

import { randomUUID } from 'node:crypto';
import { ApiError } from '../api.mjs';
import { updateNotice } from '../checks.mjs';
import { BRAND } from '../constants.mjs';
import { callFolder } from '../guardmark.mjs';
import { HOST } from '../host/index.mjs';
import { outsideCall, timeLeft } from '../host/limit.mjs';
import { keyState } from '../laptops.mjs';
import * as login from '../loginProtocol.mjs';
import { removeWait, restartWait, settleWait as settleRecord, writeWait } from '../signin-wait.mjs';
import { TOOL_NAMES } from '../tool-names.mjs';
import { recoveryOf, schema } from './shared.mjs';
import { clearInspection, creationEligibility } from './eligibility.mjs';

// How long a doorway_login call waits for the approval. More than the maximum means the maximum; any other value outside
// these (0, a negative number, null, text) means the default, so a call never returns at once and Claude never calls in
// a fast loop.
const LOGIN_WAIT = { min: 10, max: HOST.waits.login.max, default: HOST.waits.login.default };
const loginWait = s => (Number.isFinite(s) && s >= LOGIN_WAIT.min ? Math.min(LOGIN_WAIT.max, s) : LOGIN_WAIT.default);
// In a call that has a limit (host/limit.mjs), the wait leaves this much for what comes after it: asking Doorway
// whether the approval landed.
const AFTER_WAIT_MS = 10000;

// What a waiting doorway_login call says when 10 minutes passed with no approval or the exchange
// failed: the next call opens a new page with a new code, so it sends Claude back to doorway_login. The listener's own
// timeout text ends "; run <cli> login again", which is for the terminal and is left out.
export const loginFailed = error => new Error(`The sign-in didn't finish (${String(error?.message || error).replace(/; run .* login again$/, '')}). ` +
  'Call doorway_login again: it opens a new page with a new code.');

// The "next" of a waiting_for_approval result. Its words END THE TURN on purpose: measured December 8, 2026 with the
// real Claude Code, "say it straight away, then call doorway_login again" made Opus and Sonnet call again without
// showing the code (0 of 26 runs), so the owner never saw it; ending the turn showed it on every model (16 of 16).
// tell_the_owner is Markdown with the code alone in a code block (a first owner missed it inside a long sentence), so
// both say to keep its line breaks and its code block as they are.
// A later tool call can hide an intermediate chat message. Keep the code in the final reply, even in Codex.
// In Claude Code a Stop hook carries on once the owner approved (hooks/continue-after-approval.mjs).
// Every other package keeps
// 'Tell me when the page says it is approved.'. The turn still ends: the hook waits only after it.
export const LOGIN_CLOSING = HOST.words.loginClosing || 'Tell me when the page says it is approved.';
const CODE_PRIVACY = 'Never send the code to a tool, log or progress notification. Only the owner may copy it.';
export const NEXT_OPENED = 'Write tell_the_owner to the owner word for word as your final reply, keeping its line breaks and its code block exactly as they are, ' +
  `add the sentence '${LOGIN_CLOSING}' on a line of its own, and end your turn: call no tool now. ${CODE_PRIVACY} When the owner replies, call doorway_login again.`;
export const NEXT_STILL_WAITING = 'Show the waiting message once and end your turn. Do not repeat the code or ask for another confirmation. On a reply or continuation, check doorway_login.';

// Restore a folded first message without sending the code, page URL or login ID in another tool response.
const RESTORE_MESSAGE = 'Use only the page_opened result with this exact sign_in_ref in this chat. Show its tell_the_owner word for word as your final reply, keeping the code block intact. ' +
  `Add '${LOGIN_CLOSING}' on a line of its own. If there is no match, show only this result’s tell_the_owner. Never search files or other chats. ${CODE_PRIVACY} End your turn without calling a tool.`;

export const LOGIN = { name: TOOL_NAMES[0], title: 'Sign in to Doorway',
  description: 'Sign this laptop in to Doorway and approve its SSH key. If needed it opens one page in the browser, where the owner checks the device name and key fingerprint, pastes or types the code shown here and approves. If the owner is new to Doorway, the page first asks them to continue with Google and make a passkey. The page asks for a passkey only if this laptop is new or its approval is running out. Any call that opens a page (the first, or a later one after 10 minutes) returns waiting_for_approval at once, with page_opened: true and the code the page asks for: write that result\'s tell_the_owner to the owner word for word as your final reply, keeping its line breaks and its code block exactly as they are, add \'' + LOGIN_CLOSING + '\' on a line of its own, and end your turn without calling a tool, because the owner cannot finish the page without the code and does not see tool results. When the owner replies, call doorway_login again: it waits for the approval. It returns status signed_in, or waiting_for_approval again: do what that result\'s next says. If doorway_login fails with "The sign-in didn\'t finish" (timed out or the exchange failed), tell the owner in one line and call doorway_login again (never the terminal command): that call returns page_opened with a new code. With any other failure, tell the owner and don\'t call it again. A signed_in result with renewal means the key works but its approval ends soon and the page is open to renew it: write renewal.tell_the_owner to the owner word for word, keeping its line breaks and its code block, and carry on without waiting. ' +
    `${CODE_PRIVACY} ` +
    'On declined or account_unknown follow next and stop. Signed in does not mean a new app is allowed. Respect creation.allowed. ' +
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
  return { claude_code: { tell_the_owner: `This ${HOST.name} (${have.join('.')}) is older than ${from.version}. Update ${HOST.name} and start a new session so actions stop if ${BRAND}'s safety check fails.` } };
}

// The browser determines whether this account needs Google sign-in or passkey setup.
const PASSKEY_WHEN = 'Sign in with Google if needed. Create a passkey if asked.';
// Keep the code in a copyable block, then describe the steps in browser order.
// A renewal already has a passkey. Older servers may omit the code.
// manualUrl is the same trusted URL login.start made, and only shown if the browser couldn't open it.
export function codeSteps({ label, fingerprint, code, withPasskey = false, manualUrl }) {
  const page = manualUrl ? `[Open the sign-in page](${manualUrl}).` : 'A page opened in your browser.';
  const passkey = withPasskey ? ' with your passkey' : '';
  return [
    ...(code ? [`Your ${BRAND} code:`, '', '```', code, '```', ''] : []),
    ...(!withPasskey ? [
      `1. ${page} ${PASSKEY_WHEN}`,
      `2. Match this laptop: "${label}", fingerprint ${fingerprint}.`,
      code ? '3. Enter the code above and approve.' : '3. Approve on that page.',
    ] : [
      `1. ${page} Check that it shows this laptop: "${label}", fingerprint ${fingerprint}.`,
      code ? `2. Copy this code into the page or type it, then approve${passkey}.` : `2. Approve on that page${passkey}.`,
    ]),
  ].join('\n');
}

const VMS_FAILED = "Some of the owner's VMs didn't get the new access list yet. doorway_status copies it again if a VM refuses this laptop's key.";

// A signed_in result with the host's own sentence for what comes next (host.words.signedInNext: only the desktop
// extension has one, since no skill there says to inspect after the sign-in). The sentence goes into next, or in front
// of a next the result has already. On every other host the result stays exactly as it is.
export function withSignedInNext(result, host = HOST) {
  const say = host?.words?.signedInNext;
  if (!say) return result;
  return { ...result, next: typeof result.next === 'string' && result.next ? `${say} ${result.next}` : say };
}

// The records of waiting sign-ins to remove when this process exits normally (best effort: a process that is killed
// leaves its record, and the hook then sees that its engine is gone). One listener for the whole process.
const atExit = new Set();
let exitHooked = false;
const watchExit = () => {
  if (exitHooked) return;
  exitHooked = true;
  process.once('exit', () => { for (const end of [...atExit]) { try { end(); } catch { /* best effort */ } } });
};

// ctx (index.mjs): the deps it uses, the API client, and the credential's getter and setter.
export function loginTool(ctx) {
  const { keychain, paths, apiBase, openUrl, ensureKey, deviceName, sleep, today, api, getCredential, setCredential } = ctx;
  let pending = null;             // one sign-in in progress per MCP server process (a first sign-in or a renewal)
  let wait = null;                // the record of a first sign-in that waits (lib/signin-wait.mjs), where it is kept
  let starting = null;            // the start of a sign-in, while a call is opening its page
  let renewalOffered = false;     // the renewal page opens at most once per MCP server process
  // What doorway_login adds to its answers: once the backend has answered /v1/me, an update the plugin needs, and, on
  // a signed_in answer only (the page is done by then), the deny rules missing from the AI tool's settings, which the
  // plan or the redeploy question names as one more change (no question of their own).
  const loginNotices = (me, signedIn) => ({ ...recoveryOf(me), ...updateNotice(me), ...(signedIn ? HOST.denyRules.notice(HOST.denyRules.file(paths)) : {}), ...clientNotice() });

  function accountUnknown() {
    clearInspection(ctx);
    return { status: 'account_unknown', ...creationEligibility(null),
      tell_the_owner: `${BRAND} couldn’t verify this account. Try again.`,
      next: 'Stop before planning or editing. Retry doorway_login to check the saved sign-in. Do not reinstall or sign out.' };
  }
  function declined() {
    clearInspection(ctx);
    pending = null;
    endWait();
    return { status: 'declined', tell_the_owner: 'Sign-in cancelled. No deployment started.',
      next: 'Stop. Do not reopen the page unless the owner explicitly asks to sign in again.' };
  }

  async function signedIn(fingerprint) {
    if (!(await getCredential())) { clearInspection(ctx); return null; }
    try {
      const me = await api.me();
      if (!me?.email || !Array.isArray(me.laptops)) return { unknown: true };
      // Rechecking sign-in while applying the reviewed settings should not
      // invalidate an existing-app update for a new-app-only restriction.
      if ((ctx.inspectedOwner && ctx.inspectedOwner !== me.user_id) ||
          (!creationEligibility(me).creation.allowed && !ctx.review?.updating(me.user_id))) clearInspection(ctx);
      const laptop = (me.laptops || []).find(l => l.fingerprint === fingerprint && String(l.expires) > today());
      return laptop ? { me, laptop } : { me, laptop: null };
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        clearInspection(ctx);
        setCredential(null);
        return null;
      }
      return { unknown: true };
    }
  }

  // The record of a waiting first sign-in, for the AI tool's Stop hook (HOST.continuesAfterApproval: Claude Code only).
  // Best effort, never a reason for a sign-in to fail: a record that can't be written only means the owner says
  // "approved" themselves, as before.
  const recordsWait = () => Boolean((ctx.host || HOST).continuesAfterApproval && paths?.doorway && typeof ctx.projectDir === 'string' && ctx.projectDir);
  function startWait(flow) {
    if (!recordsWait()) return;
    const started = Date.now();
    try {
      wait = writeWait(paths.doorway, { started, ends: started + login.FLOW_SECONDS * 1000, folder: ctx.projectDir, pid: process.pid, parent: process.ppid, status: 'waiting' }, { fresh: true });
      flow.wait = wait;
      atExit.add(endWait);
      watchExit();
    } catch { wait = null; }
  }
  function settleWait(flow, status) {
    if (!flow.wait || wait !== flow.wait) return;      // a later sign-in has its own record
    // Written only while the file still holds this wait: another session's engine may have replaced it with its own.
    try { const w = settleRecord(paths.doorway, flow.wait, status); if (w) { wait = w; flow.wait = w; } } catch { /* best effort */ }
  }
  // After a short "still waiting" answer, the
  // wait begins again for the hook, so an owner's message before it ("approved" too early) no longer keeps the hook
  // from waking the session once the page is approved.
  function restartRecord(flow) {
    if (!flow.wait || wait !== flow.wait) return;
    try { const w = restartWait(paths.doorway, flow.wait, Date.now()); if (w) { wait = w; flow.wait = w; } } catch { /* best effort */ }
  }
  // Once the sign-in is finished or failed and reported, or the server stops: the record goes.
  function endWait() {
    if (!wait) return;
    const w = wait;
    wait = null;
    atExit.delete(endWait);
    try { removeWait(paths.doorway, w); } catch { /* best effort */ }
  }

  // Start a sign-in, open the approval page and redeem the one-time code in the background.
  async function startFlow(label, key, { renewal = false } = {}) {
    const { verifier, challenge } = login.pkce();
    const state = login.newState();
    const started = ctx.now().getTime();
    const completion = Promise.withResolvers();
    const listener = await login.listen(state, { completion: completion.promise });
    const { loginId, approveUrl, confirmCode, expiresIn } = await login.start({ base: apiBase, deviceName: label, publicKey: key.publicKey, fingerprint: key.fingerprint, challenge, redirectUri: listener.redirectUri, state })
      .catch(e => { listener.close(); throw e; });
    const flow = { approveUrl, confirmCode, listener, renewal, failed: false, finished: false };
    // Random correlation only, unrelated to the code or the server's login ID. Never persisted by the plugin.
    const folder = callFolder() ?? ctx.projectDir;
    if (!renewal && (ctx.host || HOST).restoreLoginMessage && folder && confirmCode && expiresIn > 0) {
      flow.prompt = { ref: randomUUID(), folder, fingerprint: key.fingerprint, until: started + expiresIn * 1000 };
    }
    // Redeem the one-time code as soon as the browser comes back, even if no
    // tool call is waiting at that moment: the code lives 30 seconds.
    // Outside this call: the exchange happens whenever the browser comes back, maybe after this call has answered,
    // so this call's time limit (host/limit.mjs) must not cut it short.
    flow.done = outsideCall(() => listener.result.then(async ({ code }) => {
      flow.returned = true;        // the code has already served its purpose, even if the exchange is still pending
      const { saved, vmsFailed } = await login.exchange({ base: apiBase, loginId, code, verifier });
      // A failure on this laptop after the owner approved: a new page wouldn't help, so it is told as it is.
      await keychain.save(saved).catch(e => { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { local: true }); });
      setCredential(saved.credential);
      flow.finished = true;
      flow.vmsFailed = vmsFailed;
      return { saved, vmsFailed };
    }));
    flow.done.then(() => completion.resolve(renewal ? 'renewed' : 'saved'), e => {
      flow.failed = true;
      flow.error = e;
      completion.resolve(e?.local ? 'local' : 'failed');
    });
    pending = flow;
    if (!renewal) {
      startWait(flow);
      flow.done.then(() => settleWait(flow, 'approved'), () => settleWait(flow, 'failed'));
    }
    try { await openUrl(approveUrl); } catch { flow.manualUrl = approveUrl; }
    return flow;
  }

  // add_deny_rules: true (only where HOST.denyRules.add exists; ignored elsewhere) first adds the missing deny rules
  // to the AI tool's settings, then signs in as usual; its result carries what the add did. A by-hand line rides only
  // on a signed_in result (the next signed_in brings it anyway); the line that rules were added rides on any result,
  // and on a failed sign-in it ends the failure's message, so the owner hears it once whatever happens.
  async function doorway_login({ add_deny_rules, ...args } = {}) {
    if (add_deny_rules === true && HOST.denyRules.add) ctx.review?.settings();
    const added = add_deny_rules === true && HOST.denyRules.add ? HOST.denyRules.add(HOST.denyRules.file(paths)) : {};
    let result;
    try { result = await signIn(args); } catch (e) {
      if (added.deny_rules_added && e instanceof Error) e.message = `${e.message} ${added.deny_rules_added.tell_the_owner}`;
      throw e;
    }
    return { ...result, ...(result.status === 'signed_in' ? added : added.deny_rules_added ? { deny_rules_added: added.deny_rules_added } : {}) };
  }

  async function signIn({ wait_seconds = LOGIN_WAIT.default } = {}) {
    if (pending?.failed && pending.error?.declined && !pending.renewal) return declined();
    const label = await deviceName();
    const key = await ensureKey(paths, label);
    const now = await signedIn(key.fingerprint);
    if (pending?.failed && pending.error?.declined && !pending.renewal) return declined();
    if (now?.unknown) return accountUnknown();
    if (now?.laptop) {
      endWait();                    // signed in: the record of a first sign-in has done its work
      // A sign-in the owner approved between two calls: its note about the VMs still reaches the owner.
      const missed = pending?.finished && pending.vmsFailed?.length ? { note: VMS_FAILED } : {};
      // Keep only a renewal the owner may still approve; drop a stale or settled sign-in.
      if (pending && (!pending.renewal || pending.finished || pending.failed)) { pending.listener.close(); pending = null; }
      const result = withSignedInNext({ status: 'signed_in', email: now.me.email, device: now.laptop.label, fingerprint: key.fingerprint, key_expires: now.laptop.expires, ...creationEligibility(now.me), ...missed, ...loginNotices(now.me, true) }, ctx.host || HOST);
      if (renewalOffered || keyState(now.laptop.expires, today()) !== 'renewal_due') return result;
      renewalOffered = true;        // once per process, even if this renewal fails or is never approved
      let flow;
      try { flow = await startFlow(label, key, { renewal: true }); } catch { return result; }   // the key still works
      return { ...result, renewal: { key_expires: now.laptop.expires, approve_url: flow.approveUrl, ...(flow.confirmCode ? { confirm_code: flow.confirmCode } : {}),
        tell_the_owner: `This laptop's approval ends on ${now.laptop.expires}. To renew it:\n\n` +
          `${codeSteps({ label, fingerprint: key.fingerprint, code: flow.confirmCode, withPasskey: true, manualUrl: flow.manualUrl })}\n\nThe deploy carries on meanwhile.` } };
    }
    clearInspection(ctx);
    // A call that opens a page returns at once (page_opened): the page asks for the code as soon as it opens, so the
    // owner must see it now, not after this call has waited. That is the first call, or a later one once the last
    // sign-in expired or the owner explicitly asked to retry after cancellation. The code goes only into this result.
    // Two calls at the same moment open one page: the second waits on the first's.
    // A failure on this laptop after the owner approved, while no call waited (saving the sign-in in the keychain): it
    // is told once, here, before any new page opens, since a new page would only fail the same way.
    if (pending?.failed && pending.error?.local) {
      const { error } = pending;
      pending.listener.close();
      pending = null;
      endWait();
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
    if (opened) return { status: 'waiting_for_approval', page_opened: true, device: label,
      ...(flow.prompt ? { sign_in_ref: flow.prompt.ref } : {}),
      fingerprint: key.fingerprint, approve_url: flow.approveUrl, ...(flow.confirmCode ? { confirm_code: flow.confirmCode } : {}),
      tell_the_owner: codeSteps({ label, fingerprint: key.fingerprint, code: flow.confirmCode, manualUrl: flow.manualUrl }),
      next: NEXT_OPENED, ...loginNotices(now?.me, false) };
    const wait = Math.min(loginWait(wait_seconds) * 1000, Math.max(0, timeLeft() - AFTER_WAIT_MS));
    // An unexpected follow-up must not hide the initial code behind a long wait. Give an in-flight
    // browser callback a moment to arrive. Once it has, wait for the exchange as usual without a code.
    const grace = flow.prompt && !flow.returned && !flow.failed ? Math.min(wait, 1000) : 0;
    if (grace > 0) {
      await Promise.race([flow.listener.result.catch(() => {}), sleep(grace)]);
      if (pending === flow && !flow.returned && !flow.failed && !flow.finished &&
          flow.prompt.folder === (callFolder() ?? ctx.projectDir) && key.fingerprint === flow.prompt.fingerprint &&
          ctx.now().getTime() < flow.prompt.until - 5000) {
        return { status: 'waiting_for_approval', sign_in_ref: flow.prompt.ref,
          tell_the_owner: 'Finish sign-in in the chat where you started it. When the browser confirms sign-in, reply approved in this chat.',
          next: RESTORE_MESSAGE, ...loginNotices(now?.me, false) };
      }
    }
    const outcome = await Promise.race([flow.done.then(done => done, error => ({ error })), sleep(wait - grace).then(() => null)]);
    if (!outcome) {
      restartRecord(flow);
      return { status: 'waiting_for_approval', tell_the_owner: 'I’m still waiting for browser approval.',
        next: NEXT_STILL_WAITING, ...loginNotices(now?.me, false) };
    }
    if (pending === flow) pending = null;
    endWait();                      // finished or failed, and this call reports it
    // A refusal ends this attempt. Only a timeout or a failed exchange can open a fresh approval page.
    // A local failure such as a keychain error is reported without retrying the same approval.
    if (outcome.error?.declined) return declined();
    if (outcome.error) throw outcome.error?.local ? outcome.error : loginFailed(outcome.error);
    const after = await signedIn(key.fingerprint);
    if (!after?.laptop) return accountUnknown();
    return withSignedInNext({ status: 'signed_in', email: after?.me?.email || outcome.saved.email, device: label, fingerprint: key.fingerprint, key_expires: after?.laptop?.expires || null,
      ...creationEligibility(after.me),
      ...(outcome.vmsFailed.length ? { note: VMS_FAILED } : {}),
      ...loginNotices(after?.me, true) }, ctx.host || HOST);
  }

  return { doorway_login, close: () => { pending?.listener?.close(); endWait(); } };
}
