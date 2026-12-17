// cli-plugin/plugin/lib/api.mjs
// A small client for the creator API at API_BASE. Errors carry the
// HTTP status and the API's error code, never the credential.

import { deliveryApi } from './delivery.mjs';
import { BRAND, API_BASE, CLI, appsDomain } from './constants.mjs';
import { HOST } from './host/index.mjs';
import { outOfTime, timeLeft, within } from './host/limit.mjs';
import { errorOf } from './loginProtocol.mjs';
import { NO_CONNECTION, hintFor, noAnswer, withHint } from './network-words.mjs';

// The second create request goes out only with at least this much of the call left (host/limit.mjs; always, where
// a call has no limit).
const SECOND_TRY_MS = 5000;

export class ApiError extends Error {
  // said: the API's own message, or '' when it sent none.
  constructor(status, code, message, said = '') {
    super(message || code || `HTTP ${status}`);
    this.status = status;
    this.code = code || '';
    this.said = said;
  }
}

// What a request that got no whole answer says. Doorway may have received the request, so no sentence says that
// nothing happened. The timeout keeps the name TimeoutError (createApp and limitCall tell it by that name) and the
// first error as cause; a lost connection stays the TypeError fetch threw, with a new message; an answer that was
// cut off is a TypeError too, so createApp sends its request once more after any of them.
export { NO_CONNECTION };
// A redirect is never followed (redirect: 'error'), and Doorway's API sends none: something between this computer
// and Doorway answered in its place.
export const REDIRECTED = 'Something on the network answered in Doorway\'s place with a redirect. A Wi-Fi sign-in page or a proxy may be in the way.';
export const CUT_OFF = 'Doorway\'s answer was cut off or could not be read. Call the tool again.';
const timedOut = e => e?.name === 'TimeoutError' || e?.name === 'AbortError';
const noAnswerError = (ms, e, host, base) => Object.assign(new Error(withHint(noAnswer(ms), host, base), { cause: e }), { name: 'TimeoutError' });

// host: only tests give it.
export function client({ base = API_BASE, getCredential, fetchImpl = fetch, host = HOST }) {
  async function call(method, path, body, { timeoutMs = 20000, creation } = {}) {
    const credential = await getCredential();
    if (!credential) throw new ApiError(401, 'signed_out', `Not signed in. Run ${CLI} login.`);
    const ms = within(timeoutMs);           // timeoutMs, or what is left of a call that has a limit
    if (ms <= 0) throw outOfTime();
    let res;
    try {
      res = await fetchImpl(base + path, {
        method,
        headers: { Authorization: `Bearer ${credential}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(creation ? { 'Idempotency-Key': creation.key, 'X-Doorway-Owner': creation.owner } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(ms),
        redirect: 'error',
      });
    } catch (e) {
      if (timedOut(e)) throw noAnswerError(ms, e, host, base);
      // undici's TypeError says "fetch failed" for every failed connection, and for a redirect it refused (its cause
      // says which); any other TypeError is a bug, left as it is.
      if (e instanceof TypeError && e.message === 'fetch failed') e.message = /redirect/i.test(String(e.cause?.message)) ? REDIRECTED : withHint(NO_CONNECTION, host, base);
      throw e;
    }
    // The answer's text. The time limit and a cut connection reach it too. An answer that says it went well but can't
    // be read is not an empty answer (it read as "you have no apps"): it is said, and createApp tries once more. An
    // error's page need not be JSON: its status is enough.
    let text = '';
    try { text = await res.text(); } catch (e) {
      if (timedOut(e)) throw noAnswerError(ms, e, host, base);
      if (res.ok) throw new TypeError(CUT_OFF, { cause: e });
    }
    let data = {};
    if (text) {
      try { data = JSON.parse(text); } catch (e) { if (res.ok) throw new TypeError(CUT_OFF, { cause: e }); }
      if (data === null || typeof data !== 'object' || Array.isArray(data)) { if (res.ok) throw new TypeError(CUT_OFF); data = {}; }
    }
    if (!res.ok) {
      const { code, message } = errorOf(data);
      if (res.status === 401) throw new ApiError(401, code || 'unauthenticated', `Signed out. Run ${CLI} login.`);
      const said = message.replaceAll(credential, '[credential]').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim();
      // A 403 that is not Doorway's own JSON error (no code, no message): something in between refused the request.
      const blocked = res.status === 403 && !code && !said ? hintFor(host, base) : '';
      if (blocked) throw new ApiError(403, code, `HTTP 403. ${blocked}`, '');
      throw new ApiError(res.status, code, said || `HTTP ${res.status}`, said);
    }
    return data;
  }
  // Creating an app can take close to API Gateway's 30 seconds. The backend resumes an earlier try at the
  // same app, so after a timeout, a lost connection or a 5xx the same request is sent once more.
  async function createApp({ name, subdomain, size, disk_gb, apps_domain }, creation) {
    const domain = apps_domain === undefined ? {} : { apps_domain: appsDomain(apps_domain) };
    // Older servers reject any explicit visibility. They must not silently ignore a creation ID.
    const send = () => call('POST', '/v1/apps', { name, subdomain, size, ...domain, ...(disk_gb === undefined ? {} : { disk_gb }),
      ...(creation ? { visibility: 'private' } : {}) },
      { timeoutMs: 35000, creation });
    try {
      return await send();
    } catch (e) {
      const again = e instanceof ApiError ? e.status >= 500 && e.code !== 'no_capacity'
        : e?.name === 'TimeoutError' || e?.name === 'AbortError' || e instanceof TypeError;
      if (!again) throw e;
      if (timeLeft() < SECOND_TRY_MS) throw Object.assign(e, { retried: false });
      creation?.recheck();
      try { return await send(); }
      catch (retry) {
        // A later refusal cannot establish whether the first POST succeeded.
        // Retain its uncertain result so the caller reconciles the original key.
        if (creation && retry instanceof ApiError && retry.status < 500) throw e;
        throw retry;
      }
    }
  }
  const id = appId => encodeURIComponent(appId);
  return {
    me: () => call('GET', '/v1/me'),
    apps: () => call('GET', '/v1/apps'),
    catalog: () => call('GET', '/v1/app-catalog'),
    preflight: body => call('POST', '/v1/app-preflight', body, { timeoutMs: 10000 }),
    deployment: (app, step, jobId) => call('POST', `/v1/apps/${id(app.app_id)}/deployments`, {
      step, ...(jobId ? { job_id: jobId } : {}), url: app.url, instance_id: app.instance_id,
      visibility: app.visibility, signup_suspended: Boolean(app.signup_suspended),
    }),
    deploymentResult: (appId, jobId, proof) =>
      call('POST', `/v1/apps/${id(appId)}/deployments/${id(jobId)}/result`, { proof }, { timeoutMs: 9000 }),
    ...deliveryApi(call, id),
    app: appId => call('GET', `/v1/apps/${id(appId)}`),
    sizes: () => call('GET', '/v1/sizes'),          // the price table (Change size): what each size and disk costs a month
    createApp,
    creation: key => call('GET', `/v1/app-creations/${id(key)}`),
    resync: () => call('POST', '/v1/devices/resync'),
    keyNames: appId => call('GET', `/v1/apps/${id(appId)}/keys`),
    cancelRecovery: () => call('DELETE', '/v1/recovery'),
  };
}

// Find an app by subdomain or app_id in GET /v1/apps.
export async function findApp(api, { subdomain, appId }) {
  const { apps = [] } = await api.apps();
  const app = (appId || subdomain) && apps.find(a => (appId === undefined || a.app_id === appId)
    && (subdomain === undefined || a.subdomain === subdomain));
  if (!app) throw new ApiError(404, 'not_found', `No app ${subdomain || appId} in your account. If the name is right, the app may be in another ${BRAND} account: tell the owner, and don't use a different app in its place.`);
  return app;
}
