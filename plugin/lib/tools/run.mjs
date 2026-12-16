// cli-plugin/plugin/lib/tools/run.mjs
// doorway_run: the engine runs one of a fixed list of server steps on a ready app's VM itself (run/steps.mjs): the
// deploy script, the restart, the health check, the end of a log, the list of what a copy set aside, and making one
// file readable for the app. For tool-based deployments. The deploy_with value from doorway_status
// says when the deploy steps use it. No text from the AI becomes part of a command line: only a step's name and its
// few checked words.
//
// Said plainly (design limit T2): `log` and `deploy` show what the app and its deploy.sh print, which the AI wrote.
// The app could print a key the server gave it, and the engine cannot prevent that.
//
// A step is started, then asked about (design rule 15): the engine keeps the ssh child inside itself between calls.
// If the engine restarts, that connection ends and the step's job is unknown.

import fs from 'node:fs';
import { findApp } from '../api.mjs';
import { REVIEW_RESTART, REVIEW_HEALTH, VM_SOURCE_DIR, dashboardFor, paths as pathsFor } from '../constants.mjs';
import { HOST } from '../host/index.mjs';
import { endBy } from '../host/limit.mjs';
import { PLATFORM } from '../platform/index.mjs';
import { LOG_LINES, PATTERNS, STEPS, STEP_NAMES, VM_LOGS_DIR, outputBuffer, runStep, shownOutput, stepFor } from '../run/steps.mjs';
import { hostEntry } from '../sshconfig.mjs';
import { recoverJob, trackJob } from '../sync/receipts.mjs';
import { jobRegistry } from '../sync/jobs.mjs';
import { sweepPrivate } from '../sync/ssh-settings.mjs';
import { TOOL_NAMES } from '../tool-names.mjs';
import { schema, target } from './shared.mjs';
import { settled } from './status.mjs';
import { launchDetails, showLaunch } from '../launch.mjs';

const RUN_WAIT = HOST.waits.run;
const runWait = s => (Number.isFinite(s) && s >= 0 ? Math.min(RUN_WAIT.max, s) : RUN_WAIT.default);
const ARGS = ['subdomain', 'app_id', 'step', 'lines', 'process', 'trash', 'file', 'job', 'wait_seconds'];

export const UNKNOWN_JOB = 'Doorway could not confirm that step. Check the original app and release. Do not repeat a deploy or restart without verifying the result and getting approval.';

const RUN_STEPS = HOST.words.runSteps ||
  `deploy (${STEPS.deploy.command()}), restart (${STEPS.restart.command()}), health (${STEPS.health.command()}), ` +
  `log (tail -n <lines> ${VM_LOGS_DIR}/<process>.log), set_aside (ls -A <trash>, the trash.folder doorway_sync returned) ` +
  `or make_readable (chmod g+r on one file below ${VM_SOURCE_DIR}).`;

export const RUN = { name: TOOL_NAMES[6], title: 'Run a deploy step on an app\'s VM',
  description: `Run one fixed step on a ready app's VM, with Doorway's own SSH settings: ${RUN_STEPS} ` +
    'Returns the exit status and the output (its last 8,000 characters). It takes no command. ' +
    'The app must be ready (doorway_status). A step can take minutes: a call waits up to wait_seconds; while it runs the result has running: true and a job, ' +
    'and doorway_run with just that job waits for it again. One step per app at a time, and none while doorway_sync copies to that app.',
  inputSchema: schema({ ...target,
    step: { type: 'string', enum: [...STEP_NAMES] },
    lines: { type: 'integer', enum: [...LOG_LINES], description: `For log. Default ${LOG_LINES[0]}.` },
    process: { type: 'string', pattern: PATTERNS.process, description: 'For log: the Procfile line. Default web.' },
    trash: { type: 'string', pattern: PATTERNS.trash, description: 'For set_aside: the trash.folder doorway_sync returned.' },
    file: { type: 'string', pattern: PATTERNS.file, maxLength: 200, description: `For make_readable: the file's path below ${VM_SOURCE_DIR}.` },
    job: { type: 'string', description: 'A running step\'s job, to wait for it again.' },
    wait_seconds: { type: 'integer', minimum: 0, maximum: RUN_WAIT.max, description: `Default ${RUN_WAIT.default}.` } }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } };

// ctx (index.mjs): paths(), the API client, and, in tests, the programs to run in place of the system's trusted
// ones; ctx.copyRunning(appId) says whether doorway_sync copies to that app now.
export function runTool(ctx) {
  const { api } = ctx;
  const programs = ctx.programs || PLATFORM.programs;
  const p = () => (ctx.paths?.home ? ctx.paths : pathsFor());
  const registry = jobRegistry();
  const children = new Set();    // ssh while it runs, stopped at close
  const dirs = new Set();        // the private folders of the steps running now, removed at close
  let closing = false;           // close() was called: what stops now was stopped by the engine

  // A restart by itself says nothing about whether this app's deploy ran. A new copy
  // clears the previous build. Consume a successful build once, never on a poll.
  const built = new Set();
  function resetBuild(appId) { built.delete(appId); }

  async function answer(job, deadline, progress) {
    const left = Math.max(0, deadline - Date.now());
    let timer;
    const done = await Promise.race([job.promise, new Promise(r => { timer = setTimeout(() => r(null), left); timer.unref?.(); })]);
    clearTimeout(timer);
    const about = { job: job.id, app: job.subdomain, step: job.step };
    if (!done) {
      const { output, output_cut } = shownOutput(job.out.text(), { dir: job.dir, home: p().home, limit: job.shown });
      return { running: true, ...about, seconds_so_far: Math.round((Date.now() - job.started) / 1000),
        output_so_far: output, ...(output_cut ? { output_cut } : {}),
        next: 'The step goes on. Call doorway_run with only this job to wait for it again.' };
    }
    const { ok } = done;
    const result = { running: false, ...done, ...about };
    if (ok && job.afterBuild) {
      result.tell_the_owner = 'Code deployed. I’m checking that the app responds.';
      result.next = 'Show this update once, then run the health step now. Wait for it to pass before reporting the app ready.';
      if (!job.announced) {
        job.announced = true;
        progress(result.tell_the_owner);
      }
    }
    if (job.step === 'health' && done.link_pending) {
      return { ...result, tell_the_owner: 'The app started. I haven’t confirmed its link yet.',
        next: 'Show the status once. Retry only health on the same app after a brief wait, at most twice. ' +
          'If still pending, provide its dashboard link. Do not repeat the upload or restart, and do not announce success.' };
    }
    if (job.step === 'health' && done.release_changed) {
      return { ...result, next: 'Stop. The current release could not be verified. Check the original app in the dashboard. Never start a second server.' };
    }
    if (job.step === 'health') {
      if (job.launch) {
        result.launch = job.launch;
        result.next = 'The app responded. Show the launch heading, message and links now. Use Open app and the supplied action_label. No approval or further checks needed.';
      } else result.next = ok ? (ctx.review ? 'The app responded. No new deployment to announce.'
        : 'The app responded. Report the app and dashboard links now. No further checks needed.')
        : 'The app is not ready. Tell the owner, then check the log and follow the recovery steps.';
    }
    return result;
  }

  async function doorway_run(args = {}, progress = () => {}) {
    const deadline = endBy(Date.now() + runWait(args?.wait_seconds) * 1000);     // or the end of a limited call's time
    const extra = Object.keys(args || {}).filter(k => !ARGS.includes(k));
    if (extra.length) throw new Error(`Nothing was run: doorway_run takes only ${ARGS.join(', ')}.`);
    sweepPrivate(p());
    if (args.job !== undefined) {
      const job = registry.get(args.job);
      if (!job) {
        const receipt = await recoverJob(ctx, args.job, false);
        if (receipt) return receipt;
        throw new Error(UNKNOWN_JOB);
      }
      return answer(job, deadline, progress);
    }
    const step = stepFor(args);                                  // refused before anything is asked or started
    if (!programs?.ssh || !fs.existsSync(programs.ssh)) throw new Error(`Nothing was run: Doorway has no trusted ssh on this ${PLATFORM.label || 'computer'}.`);
    const listed = await findApp(api, { subdomain: args.subdomain, appId: args.app_id });
    const app = await api.app(listed.app_id);
    if (app.app_id !== listed.app_id || app.subdomain !== listed.subdomain) throw new Error('The destination changed. Check the app again.');
    const credential = await ctx.getCredential?.();
    const not = (message, extraFields = {}) => ({ ok: false, started: false, status: app.status, message, dashboard_url: dashboardFor(app.app_id), ...extraFields });
    if (app.status === 'failed' || app.status === 'deleting') return not(`The app is ${app.status}. Check the dashboard.`);
    const message = settled(app);
    if (message) return not(message, { next: 'Tell the owner this message. Don\'t sync or deploy to this app.' });
    const entry = app.status === 'ready' ? hostEntry(app) : null;
    if (!entry) return not(`The app isn't ready yet (status ${app.status}): call doorway_status until it is ready, then doorway_run again.`);
    // Checked last, with nothing awaited between here and the start, so two calls can't both start.
    const busy = registry.runningFor(app.app_id);
    if (busy) {
      return not(`The step ${busy.step} is running on this app, so nothing new was started: call doorway_run with only its job to wait for it, then run ${step.step}.`,
        { running_step: { job: busy.id, step: busy.step } });
    }
    const copy = ctx.copyRunning?.(app.app_id);
    if (copy) {
      return not('doorway_sync is copying to this app, so nothing was run: call doorway_sync with only its job to wait for the copy, then run this step.',
        { running_copy: { job: copy.id } });
    }
    const approval = ['deploy', 'restart', 'make_readable'].includes(step.step) ? ctx.review?.target(app) : null;
    const out = outputBuffer();
    const receipt = step.step === 'health' && ctx.review?.awaiting(app);
    if (step.step === 'health' && ctx.review?.unmatched(app)) {
      return not('The current app no longer matches the deployment I started. Check its dashboard.', {
        release_changed: true, next: 'Stop. Do not announce success, start another server or repeat the deployment.' });
    }
    if (receipt) step.command = REVIEW_HEALTH;
    if (step.step === 'restart' && approval && built.has(app.app_id)) step.command = REVIEW_RESTART;
    const afterBuild = step.step === 'restart' && built.has(app.app_id);
    if (step.step === 'deploy' || step.step === 'restart') resetBuild(app.app_id);
    const job = registry.start({ appId: app.app_id, subdomain: entry.subdomain }, () => runStep({ step, entry, p: p(), programs, out, children, stopped: () => closing,
      onDir: d => { job.dir = d; dirs.add(d); } })
      .then(async result => {
        const { ok } = result;
        const stamp = out.text().match(/(?:^|\n)KC_WEB=([0-9a-f]{32})\s*$/)?.[1];
        if (stamp && (receipt || (approval && afterBuild))) {
          result.output = result.output?.replace(/(?:^|\n)KC_WEB=[0-9a-f]{32}\s*$/, '');
        }
        if (step.step === 'deploy' && ok) built.add(app.app_id);
        if (step.step === 'restart' && ok && afterBuild) ctx.review?.completed(approval, stamp);
        if (receipt && ok && !closing) {
          if (!stamp || receipt.stamp !== stamp) return { ...result, ok: false, release_changed: true,
            error: 'The running web process could not be matched to this deployment.' };
          const link = await api.checkLink(app).catch(error => error?.code === 'target_changed' ? { changed: true } : null);
          if (link?.changed) return { ...result, ok: false, release_changed: true,
            error: 'The app changed while its link was being checked.' };
          if (link?.reachable !== true || link.app_id !== app.app_id ||
              link.instance_id !== app.instance_id || link.url !== app.url) {
            return { ...result, ok: false, link_pending: true, dashboard_url: dashboardFor(app.app_id) };
          }
          const kind = !closing && ctx.review?.healthy(app, receipt);
          if (kind) {
            job.launch = launchDetails(app, kind);
            // Only a new app gets a browser card. Polls and updates stay in chat.
            if (kind === 'create' && job.launch) showLaunch(job.launch, ctx.openUrl);
          }
        }
        return result;
      }).finally(() => { if (job.dir) dirs.delete(job.dir); }));
    trackJob(ctx, job, credential, app, step.step);
    Object.assign(job, { step: step.step, afterBuild, out, shown: step.shown });
    return answer(job, deadline, progress);
  }

  // The engine is closing: stop what runs (its ssh connections end) and remove the private folders now.
  function close() {
    closing = true;
    for (const child of children) { try { child.kill('SIGTERM'); } catch { /* already gone */ } }
    for (const dir of dirs) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the next sweep */ } }
  }

  return { doorway_run, resetBuild, close, stepRunning: appId => registry.runningFor(appId) };
}
