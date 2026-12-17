// cli-plugin/plugin/lib/tools/sync.mjs
// doorway_sync: the engine copies the project to a ready app's VM itself, with the system's trusted rsync, so the
// leave-outs and the trash are code and not words in a command the AI runs (design rules 10 to 15). A copy is
// started, then asked about. The deploy steps use it when doorway_status answers deploy_with: "tools".

import fs from 'node:fs';
import { findApp } from '../api.mjs';
import { dashboardFor, paths as pathsFor } from '../constants.mjs';
import { HOST } from '../host/index.mjs';
import { endBy } from '../host/limit.mjs';
import { procfileAppHosts } from '../inspect.mjs';
import { PLATFORM } from '../platform/index.mjs';
import { toolProjectFolderLater } from '../project.mjs';
import { hostEntry } from '../sshconfig.mjs';
import { runCopy } from '../sync/copy.mjs';
import { recoverJob, trackJob } from '../sync/receipts.mjs';
import { jobRegistry } from '../sync/jobs.mjs';
import { BRING_NAMES, checkBring, checkLeaveOut } from '../sync/leave-outs.mjs';
import { sweepPrivate } from '../sync/ssh-settings.mjs';
import { runPack } from '../sync/transport-pack.mjs';
import { lineEndingNotes, walkProject } from '../sync/walk.mjs';
import { TOOL_NAMES } from '../tool-names.mjs';
import { schema, target } from './shared.mjs';
import { settled } from './status.mjs';

// The longest a doorway_sync call waits for its copy, and its wait when the call names none (seconds); read as
// doorway_status reads its own.
export const UNKNOWN_COPY = 'Doorway knows nothing about that copy. Check the original app and upload status. Do not repeat the copy without verifying the destination and getting approval.';
const SYNC_WAIT = HOST.waits.sync;
const syncWait = s => (Number.isFinite(s) && s >= 0 ? Math.min(SYNC_WAIT.max, s) : SYNC_WAIT.default);
const LEFT_OUT_SHOWN = 20;
const ARGS = ['subdomain', 'app_id', 'project_dir', 'leave_out', 'bring', 'job', 'wait_seconds'];
const YES = { approved: { type: 'boolean', description: 'True only after the owner said yes in this conversation to the plan or to "Redeploy to <url>?".' } };

export const SYNC = { name: TOOL_NAMES[5], title: 'Copy the project to an app',
  description: 'Copy the project folder to a ready app\'s VM (into /srv/app/source) with Doorway\'s own rsync. What the copy replaces or removes there goes to a new trash folder, and the result lists it. Always left out: .env files (any .env*, *.env, .envrc), the Doorway SSH key, .git, and the build folders node_modules, .venv, __pycache__, .next and the top-level dist/ and build/. leave_out adds folders by plain relative name (for example data or uploads/tmp); bring copies one of those build folders along. Links that lead out of the project and files with a second name (a hard link) are left out and named in left_out. The app must be ready (doorway_status). A copy can take minutes: a call waits up to wait_seconds; while it runs the result has running: true and a job, and doorway_sync with just that job waits for it again. One copy per app at a time, and none while doorway_run runs a step on that app. ' + (HOST.copyNeedsYes ? 'Copy only after the owner\'s yes to the plan or to "Redeploy to <url>?", with approved: true. No copy goes to an app that the project\'s Procfile does not name: the result then says what the owner must change.' : 'The deploy steps say when to use this tool: follow them as written.'),
  inputSchema: schema({ ...target,
    project_dir: { type: 'string', description: HOST.words.projectDirDefault },
    leave_out: { type: 'array', maxItems: 50, items: { type: 'string', pattern: '^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$', maxLength: 200 }, description: 'Folders to leave out as well, by plain relative name.' },
    bring: { type: 'array', items: { type: 'string', enum: [...BRING_NAMES] }, description: 'Build folders to copy along.' },
    job: { type: 'string', description: 'A running copy\'s job, to wait for it again.' },
    wait_seconds: { type: 'integer', minimum: 0, maximum: SYNC_WAIT.max, description: `Default ${SYNC_WAIT.default}.` }, ...(HOST.copyNeedsYes ? YES : {}) }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } };

// How this system copies (piece S1b): the system layer's copy field (platform/), or, in tests, ctx.copy; never a
// tool argument. A layer without the field copies with rsync when it names one and packs when it does not.
// { way: 'rsync' | 'pack', send: 'binary' | 'base64', executable: 'bit' | 'shebang' }.
export function copyWay(layer, programs) {
  const way = layer?.way === 'rsync' || layer?.way === 'pack' ? layer.way : programs?.rsync ? 'rsync' : 'pack';
  return { way, send: layer?.send === 'base64' ? 'base64' : 'binary', executable: layer?.executable === 'shebang' ? 'shebang' : 'bit' };
}

// The host name of an app's address, in lower case, without a port or a trailing dot, or null.
export const targetHost = u => { try { return new URL(u).hostname.toLowerCase().replace(/\.$/, '') || null; } catch { return null; } };
// Where a yes is asked before a copy (copyNeedsYes): a Procfile that names another app stops the copy, whatever approved
// says. The AI there has no tool that changes files, so the owner changes the Procfile's line first.
export const OTHER_APP_MESSAGE = 'Nothing was copied: this project\'s Procfile names another app.';
export const NO_ADDRESS_MESSAGE = 'Nothing was copied: Doorway gave no address for this app, so the Procfile\'s app cannot be checked. Call doorway_status, then try again.';
export const otherAppTell = (named, there, url) => `This project's Procfile names another app: its web line says DOORWAY_APP_HOST=${named}. ` +
  `Before this project can go to ${url}, that line must say DOORWAY_APP_HOST=${there}. I have no tool that changes files, so please change that line yourself and tell me when it is done. ` +
  `The copy then replaces what runs at ${url} now.`;
export const OTHER_APP_NEXT = 'Nothing is copied to an app that the Procfile does not name, also with approved: true. If the owner named this app themselves or said yes to a plan for it, ' +
  'tell the owner tell_the_owner and end your turn; when they say the line is changed, call doorway_inspect again, and copy only when its project_app shows this app with in_your_apps: true ' +
  'and the owner has said yes to the plan or to "Redeploy to <url>?". If the owner did not, this is the wrong app: don\'t ask for that change, tell the owner which app the Procfile names, and end your turn.';

// A path the walk found, for a result: printable, at most 200 characters.
const shown = s => String(s).replace(/[\x00-\x1f\x7f-\x9f]/g, '?').slice(0, 200);

// ctx (index.mjs): the project folder the AI tool gave, paths(), the API client, the clock, and, in tests, the
// programs to run in place of the system's trusted ones, and the way to copy (copy, as copyWay reads it).
export function syncTool(ctx) {
  const { api, now } = ctx;
  const programs = ctx.programs || PLATFORM.programs;
  const way = copyWay(ctx.copy || PLATFORM.copy, programs);
  const p = () => (ctx.paths?.home ? ctx.paths : pathsFor());
  const registry = jobRegistry();
  const children = new Set();    // rsync and ssh while they run, stopped at close
  const dirs = new Set();        // the private folders of the copies running now, removed at close

  // The job's result when it ends before the deadline, or that it is still running.
  async function answer(job, deadline) {
    const left = Math.max(0, deadline - Date.now());
    let timer;
    const done = await Promise.race([job.promise, new Promise(r => { timer = setTimeout(() => r(null), left); timer.unref?.(); })]);
    clearTimeout(timer);
    const about = { job: job.id, app: job.subdomain, ...job.extra };
    if (!done) {
      return { running: true, ...about, seconds_so_far: Math.round((Date.now() - job.started) / 1000),
        next: 'The copy goes on. Call doorway_sync with only this job to wait for it again.' };
    }
    return { running: false, ...done, ...about };
  }

  async function doorway_sync(args = {}) {
    const deadline = endBy(Date.now() + syncWait(args?.wait_seconds) * 1000);     // or the end of a limited call's time
    const asks = (ctx.host || HOST).copyNeedsYes === true;
    const allowed = asks ? [...ARGS, 'approved'] : ARGS;
    const extra = Object.keys(args || {}).filter(k => !allowed.includes(k));
    if (extra.length) throw new Error(`Nothing was copied: doorway_sync takes only ${allowed.join(', ')}.`);
    sweepPrivate(p());
    if (args.job !== undefined) {
      const job = registry.get(args.job);
      if (!job) {
        const receipt = await recoverJob(ctx, args.job, true);
        if (receipt) return receipt;
        throw new Error(UNKNOWN_COPY);
      }
      return answer(job, deadline);
    }
    const leaveOut = checkLeaveOut(args.leave_out);
    const bring = checkBring(args.bring);
    if (way.way === 'rsync' && (!programs?.rsync || !programs?.ssh || !fs.existsSync(programs.rsync))) throw new Error(`Doorway can't copy from this ${PLATFORM.label || 'computer'} itself: it has no trusted rsync.`);
    if (way.way === 'pack' && (!programs?.ssh || !fs.existsSync(programs.ssh))) throw new Error(`Doorway can't copy from this ${PLATFORM.label || 'computer'} itself: it has no trusted ssh.`);
    const root = await toolProjectFolderLater(ctx, args.project_dir);       // refused before anything is read or asked (project.mjs)
    const listed = await findApp(api, { subdomain: args.subdomain, appId: args.app_id });
    const already = () => registry.runningFor(listed.app_id);
    const note = 'A copy of this app was already running, so nothing new was started: this is that copy.';
    if (already()) return { ...(await answer(already(), deadline)), note };
    const app = await api.app(listed.app_id);
    if (app.app_id !== listed.app_id || app.subdomain !== listed.subdomain) throw new Error('The destination changed. Check the app again.');
    const credential = await ctx.getCredential?.();
    const not = (message, extraFields = {}) => ({ ok: false, started: false, status: app.status, message, dashboard_url: dashboardFor(app.app_id), ...extraFields });
    if (app.status === 'failed' || app.status === 'deleting') return not(`The app is ${app.status}. Check the dashboard.`);
    const message = settled(app);
    if (message) return not(message, { next: 'Tell the owner this message. Don\'t sync or deploy to this app.' });
    const entry = app.status === 'ready' ? hostEntry(app) : null;
    if (!entry) return not(`The app isn't ready yet (status ${app.status}): call doorway_status until it is ready, then doorway_sync again.`);
    if (already()) return { ...(await answer(already(), deadline)), note };
    const step = ctx.stepRunning?.(app.app_id);     // doorway_run: nothing is awaited from here to the start
    if (step) return not(`The step ${step.step} is running on this app, so nothing was copied: call doorway_run with only its job to wait for it, then copy.`, { running_step: { job: step.id, step: step.step } });
    if (asks) {
      // A Procfile that names another app: nothing is copied, also with approved: true (read at once, so nothing is
      // awaited here).
      // A web line with DOORWAY_APP_HOST twice counts as naming another app when either value is another host. When the
      // Procfile names a host but the app has no address to compare it with, nothing is copied either (fail closed).
      const hosts = procfileAppHosts(root);
      if (hosts.length) {
        const url = targetHost(listed.url) ? listed.url : app.url, there = targetHost(url);
        if (!there) return not(NO_ADDRESS_MESSAGE);
        const named = hosts.find(h => h !== there);
        if (named) return not(OTHER_APP_MESSAGE, { tell_the_owner: otherAppTell(named, there, url), next: OTHER_APP_NEXT });
      }
      if (args.approved !== true) {
        return not('Nothing was copied: ask the owner first.', { ask_the_owner: `Redeploy to ${listed.url}?`,
          next: 'If the owner said yes to the plan for this app in this conversation, call doorway_sync again with approved: true. Otherwise ask ask_the_owner as the last words of your message and end your turn; call doorway_sync with approved: true only after the owner\'s yes.' });
      }
    }
    ctx.review?.target(app, root);
    const { found, entries } = walkProject(root, { bring, leaveOut, collect: way.way === 'pack' });
    const lines = lineEndingNotes(root);
    ctx.resetBuild?.(app.app_id);
    const job = registry.start({ appId: app.app_id, subdomain: entry.subdomain }, () => {
      let dir = null;
      const run = { root, entry, p: p(), programs, now: now(), bring, leaveOut, found: found.map(f => f.path), children,
        onDir: d => { dir = d; dirs.add(d); } };
      return (way.way === 'pack' ? runPack({ ...run, entries, form: way.send, executable: way.executable }) : runCopy(run))
        .then(result => { if (result.ok) ctx.copiedTo?.(app); return result; })
        .finally(() => { if (dir) dirs.delete(dir); });
    });
    trackJob(ctx, job, credential, app, 'copy', root);
    job.extra = { way: way.way, left_out: found.slice(0, LEFT_OUT_SHOWN).map(f => ({ path: shown(f.path), why: f.why })),
      ...(found.length > LEFT_OUT_SHOWN ? { left_out_not_shown: found.length - LEFT_OUT_SHOWN } : {}),
      ...(lines.length ? { line_endings: { tell_the_owner: lines.join(' ') } } : {}) };
    return answer(job, deadline);
  }

  // The engine is closing: stop what runs and remove the private folders now, since a stopped child's own cleanup
  // may not get to run.
  function close() {
    for (const child of children) { try { child.kill('SIGTERM'); } catch { /* already gone */ } }
    for (const dir of dirs) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the next sweep */ } }
  }

  return { doorway_sync, close, copyRunning: appId => registry.runningFor(appId) };
}
