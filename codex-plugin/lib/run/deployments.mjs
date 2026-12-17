// The owner still approves the same tools and uses their own pinned connection.
// A remembered target is a lookup hint, never authority. Each action needs a
// fresh, matching detail response. Only the backend interprets VM proofs.
import { dashboardFor } from '../constants.mjs';
import { hostEntry } from '../sshconfig.mjs';
import { runStep } from './steps.mjs';

const ID = /^[0-9a-f]{32}$/;
const TICKET = /^v1 (deploy|restart|health|probe) ([0-9a-f]{32}) [0-9]{16} [0-9a-f]{32}$/;
const PROOF = /^[a-zA-Z0-9_-]{108}\n$/;
const changed = () => ({ ok: false, release_changed: true, error: 'The running app could not be matched to this deployment.' });
const uncertain = () => ({ ok: false, error: 'Could not confirm this step. Check the original app and release before proceeding.',
  next: 'Do not repeat the upload, build or restart. Verify the original app in the dashboard.' });

function matches(app, current) {
  return current?.deployment_protocol === 1 && current.status === 'ready' &&
    current.app_id === app.app_id && current.subdomain === app.subdomain &&
    current.instance_id === app.instance_id && current.url === app.url &&
    current.visibility === app.visibility && Boolean(current.signup_suspended) === Boolean(app.signup_suspended);
}

export function deployments(ctx) {
  const hints = new Map();
  const jobs = new Map();
  function forget(id) { hints.delete(id); jobs.delete(id); }
  function remember(app) {
    if (app?.deployment_protocol !== undefined) hints.set(app.app_id, app);
  }
  function lookup({ subdomain, app_id }) {
    if (!subdomain && !app_id) return;
    return [...hints.values()].find(app => (subdomain === undefined || subdomain === app.subdomain) &&
      (app_id === undefined || app_id === app.app_id));
  }

  async function relay({ app, step, approval, receipt, job, launch, ...transport }) {
    const id = app.app_id;
    if (app.deployment_protocol !== 1) return changed();
    remember(app);
    const prior = jobs.get(id);
    // A restart or health request cannot silently switch to a standalone
    // operation when a reviewed job was interrupted.
    if (receipt && (!receipt.deployment || receipt.deployment !== prior?.id)) return changed();
    if (prior?.unknown) return uncertain();
    const diagnostic = step.step === 'health' && prior?.next !== 'health';
    const previous = step.step === 'deploy' || diagnostic ? undefined : prior?.id;
    let first;
    try {
      first = await ctx.api.deployment(app, step.step, previous);
    } catch (e) {
      if (e?.code === 'target_changed' || e?.code === 'deployment_changed') return changed();
      return { ok: false, started: false, error: 'Could not prepare the deployment step. Check sign-in and the original app.' };
    }
    const { ticket, job_id: jobId, app: current } = first || {};
    const parsed = typeof ticket === 'string' && TICKET.exec(ticket);
    if (!matches(app, current) || !parsed || parsed[1] !== (diagnostic ? 'probe' : step.step) || parsed[2] !== jobId ||
        !ID.test(jobId) || (previous && jobId !== previous) || transport.stopped()) return changed();
    const entry = hostEntry(current);
    const expected = hostEntry(app);
    if (!entry || !expected || entry.host !== expected.host || entry.user !== expected.user ||
        entry.hostKeys.length !== expected.hostKeys.length ||
        !entry.hostKeys.every(key => expected.hostKeys.includes(key)) ||
        (approval && ctx.review.target(current) !== approval) ||
        (receipt && ctx.review?.awaiting(current) !== receipt)) return changed();

    if (!diagnostic) jobs.set(id, { unknown: true });
    let proof;
    const result = await runStep({ ...transport, entry, step, ticket, onProof: value => { proof = value; } });
    if (!result.ok || !PROOF.test(proof) || transport.stopped()) {
      return { ...uncertain(), seconds: result.seconds, exit_status: result.exit_status };
    }

    // Only the exact signed result may be re-delivered after a network error.
    // No retry here ever opens SSH again or reissues an action.
    const report = () => ctx.api.deploymentResult(id, jobId, proof.slice(0, -1));
    let done;
    try {
      try { done = await report(); } catch (e) {
        if (e?.status < 500 || transport.stopped()) throw e;
        done = await report();
      }
    } catch (e) {
      return ['target_changed', 'deployment_changed', 'invalid_receipt'].includes(e?.code) ? changed() : uncertain();
    }
    if (transport.stopped() || done?.job_id !== jobId || !Number.isInteger(done.exit_status) ||
        done.exit_status < 0 || done.exit_status > 255) return uncertain();
    const status = done.status;
    if (status === 'changed') return changed();
    if (status === 'failed' && done.exit_status) {
      if (done.next !== null && !(done.next === 'health' && step.step === 'health' && previous)) return uncertain();
      if (done.next === 'health') jobs.set(id, { id: jobId, next: done.next });
      else if (!diagnostic) jobs.delete(id);
      return { ...result, ok: false, exit_status: done.exit_status };
    }
    if (done.exit_status !== 0) return uncertain();
    if (step.step === 'deploy' && status === 'built' && done.next === 'restart') {
      jobs.set(id, { id: jobId, next: done.next });
    } else if (step.step === 'restart' && status === 'restarted' && done.next === 'health' && previous) {
      jobs.set(id, { id: jobId, next: done.next });
      ctx.review?.completed(approval, null, jobId);
      job.afterBuild = true;
    } else if (step.step === 'health' && previous && ((status === 'pending' && done.next === 'health') ||
        (status === 'unconfirmed' && done.next === null))) {
      if (status === 'pending') jobs.set(id, { id: jobId, next: done.next });
      else jobs.delete(id);
      return { ...result, ok: false, link_pending: true, dashboard_url: dashboardFor(id),
        ...(status === 'unconfirmed' ? { retries_exhausted: true } : {}) };
    } else if (step.step === 'health' && status === 'ready' && previous && done.next === null) {
      jobs.delete(id);
      if (receipt) launch(current, receipt);
    } else if (status === 'done' && done.next === null && !previous && !receipt && step.step !== 'deploy') {
      if (!diagnostic) jobs.delete(id); // standalone maintenance, never a launch
    } else return uncertain();
    return result;
  }

  return { remember, lookup, relay, forget };
}
