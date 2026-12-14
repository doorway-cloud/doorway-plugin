// cli-plugin/plugin/lib/sync/jobs.mjs
// The copies this engine has started (design rule 15: start, then ask). One copy per app at a time; a finished
// copy's result can be asked for again for 10 minutes, then it is forgotten. The full result lives only in memory. receipts.mjs
// can recover the last local outcome of an upload, build or activation after an engine restart.

import crypto from 'node:crypto';

export const KEPT_MS = 10 * 60 * 1000;
export const JOB_RE = /^[0-9a-f]{16}$/;

export function jobRegistry({ keptMs = KEPT_MS } = {}) {
  const jobs = new Map();        // id -> { id, appId, subdomain, started, promise, result }
  const running = new Map();     // appId -> id

  // start(fn): fn() returns the copy's promise; it never rejects (runCopy). Returns the job.
  function start({ appId, subdomain }, fn) {
    const id = crypto.randomBytes(8).toString('hex');
    const job = { id, appId, subdomain, started: Date.now(), result: null };
    jobs.set(id, job);
    running.set(appId, id);
    job.promise = Promise.resolve().then(fn).catch(e => ({ ok: false, error: String(e?.message || e).slice(0, 500) })).then(result => {
      job.result = result;
      job.finished = Date.now();
      if (running.get(appId) === id) running.delete(appId);
      setTimeout(() => jobs.delete(id), keptMs).unref();
      return result;
    });
    return job;
  }

  return {
    start,
    get: id => (typeof id === 'string' && JOB_RE.test(id) ? jobs.get(id) || null : null),
    runningFor: appId => jobs.get(running.get(appId)) || null,
  };
}
