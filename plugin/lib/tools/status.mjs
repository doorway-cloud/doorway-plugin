// cli-plugin/plugin/lib/tools/status.mjs
// doorway_status: report an app and its VM, wait for it to be ready, then write the ssh files and return the
// commands for one sync. With no app given, list the owner's apps.

import { findApp } from '../api.mjs';
import { BRAND, DISK_SIZES, IDENTITY_HEADER, IDENTITY_ISSUER, TRASH_KEPT, VM_DATA_DIR, VM_HEALTH, VM_RESTART, VM_SOURCE_DIR, alias, dashboardFor } from '../constants.mjs';
import { updateNotice } from '../checks.mjs';
import { HOST } from '../host/index.mjs';
import { endBy, within } from '../host/limit.mjs';
import { PLATFORM } from '../platform/index.mjs';
import { settleFiles } from '../migrate.mjs';
import { readableTime } from '../recovery.mjs';
import { KNOWN_HOSTS_SHOWN, SSH_CONFIG_SHOWN } from '../shown.mjs';
import { hostEntry, rsyncCommand, saveHost, sshCommand, trashFolder } from '../sshconfig.mjs';
import { TOOL_NAMES } from '../tool-names.mjs';
import { SIZE_NAMES, recoveryOf, schema, target, visibility } from './shared.mjs';

// The longest a doorway_status call waits for the VM, and its wait when the call names none (seconds).
const STATUS_WAIT = HOST.waits.status;
// As doorway_login treats its wait: more than the maximum means the maximum, and anything that isn't a finite number
// from 0 up (text, null, a negative number) means the default. Text once made the deadline NaN, which never passed.
const statusWait = s => (Number.isFinite(s) && s >= 0 ? Math.min(STATUS_WAIT.max, s) : STATUS_WAIT.default);

// An app's size as doorway_status shows it: size, memory_gib (from the table), disk_gb, and disk_growing_to while the
// VM hasn't said its disk grew yet.
function sizeOf(app, table) {
  const s = (table?.sizes || []).find(x => x.size === app.size);
  const disk = Number(app.disk_gb) || DISK_SIZES[0];
  const target = Number(app.disk_gb_target) || 0;
  return { size: app.size, ...(s ? { memory_gib: s.memory_gib } : {}), disk_gb: disk, ...(target > disk ? { disk_growing_to: target } : {}) };
}

// What doorway_status says while a size change has the server stopped; it waits through it.
function resizingNote(app) {
  const to = SIZE_NAMES[app.resize?.size_to];
  return `The app is being resized${to ? ` to ${to}` : ''}. It's offline for a minute or two; doorway_status waits.`;
}

// What doorway_status says at once for an app that waiting won't make ready, or null to wait. doorway_sync says the same.
export function settled(app) {
  if (app.status === 'deleted') {
    const until = readableTime(app.destroy_after);
    return `This app was deleted. It can be brought back with Undo on the dashboard${until ? ` until ${until}` : ' for a few days'}. After that it is removed for good.`;
  }
  if (app.status === 'missing') {
    const disk = app.data_kept === true ? '. Its data is kept, and' : app.data_kept === false ? '. No data disk was found, and' : ', and';
    return `This app's server is missing${disk} the ${BRAND} team has been told. Nothing to do here.`;
  }
  if (app.status === 'paused') {
    return `${BRAND} paused this app after a report about it, so nobody can open it. Only the ${BRAND} team can lift the pause: the dashboard says how to reach them.`;
  }
  if (app.status === 'stopped') {
    return app.stop_reason === 'traffic' ? `Stopped because it sent 20 GB in a day; only the ${BRAND} team can start it again.` : 'The app\'s server is stopped.';
  }
  return null;
}

// An app's health (step 4, part 6): Doorway asks a running app for /health once a minute, from outside through the
// gate, and 3 failed checks in a row make it down. { health } as the backend sent it, plus { down } with words for
// the owner and the next step while it is down; {} when the backend sent no health.
function healthOf(app) {
  const h = app.health;
  if (!h || typeof h !== 'object' || typeof h.status !== 'string') return {};
  const health = { status: h.status, checked_at: h.checked_at ?? null, failures: Number.isInteger(h.failures) ? h.failures : 0,
    ...(typeof h.since === 'string' ? { since: h.since } : {}) };
  if (h.status !== 'down') return { health };
  const since = readableTime(h.since);
  return { health, down: {
    tell_the_owner: `The app is down${since ? ` since ${since}` : ''}: its /health hasn't answered ${BRAND}'s checks ` +
      `(${health.failures} failed in a row, once a minute). ${BRAND} emailed the owner, and emails again when it's back.`,
    next: 'Tell the owner tell_the_owner in one line. Read the end of the log (/srv/app/logs/web.log), fix the cause, ' +
      'then sync, deploy and restart again. The dashboard shows down until the next good check.' } };
}

// Which path a deploy takes, decided by the AI-tool layer and the system layer together, never by the AI:
// "commands" (the AI runs the rsync and ssh commands in its own shell, as before) or "tools" (doorway_sync and
// doorway_run) when the AI tool's shell can't reach the server, the AI tool's layer deploys with the tools
// (deploysWithTools: Claude Code), or this system has no trusted rsync.
export function deployWith({ host = HOST, programs = PLATFORM.programs } = {}) {
  return host?.shellReachesServer === false || host?.deploysWithTools === true || !programs?.rsync ? 'tools' : 'commands';
}

// What doorway_status says it returns once ready, for a layer without words of its own (Claude Code): with
// deploysWithTools, deploy_with "tools" and no rsync command (readyResult below); else the rsync command, as before.
const READY_WORDS = HOST.deploysWithTools
  ? `When ready it writes ${SSH_CONFIG_SHOWN} and ${KNOWN_HOSTS_SHOWN}, checks that SSH logs in, and returns deploy_with: "tools" (copy with doorway_sync and run the server steps with doorway_run), the ssh alias, the app URL, the dashboard URL and the identity note settings.`
  : `When ready it writes ${SSH_CONFIG_SHOWN} and ${KNOWN_HOSTS_SHOWN}, checks that SSH logs in, and returns the ssh alias, the rsync command with a new trash folder for this one sync, the app URL, the dashboard URL and the identity note settings.`;

export const STATUS = { name: TOOL_NAMES[3], title: 'App and VM status',
  description: `For app lookup, health summaries or dashboard links across chats, call with no arguments. Supplying a target prepares local server access and is only for deployment. Report an app and its VM. Waits up to wait_seconds for the VM to be ready; for an app that is deleted, missing, stopped or failed it returns at once with a message to tell the owner. ${HOST.words.statusReady || READY_WORDS} Each app has health: up, down or unknown (not checked yet, or not running); a down app's /health failed Doorway's last 3 checks, and the result has down.tell_the_owner to tell the owner. Each app says its size, memory_gib and disk_gb. While a size change has the server stopped (status resizing) it waits, as for a VM that is starting. With no app given, lists the owner's apps. A result with update: tell the owner update.tell_the_owner in one line.`,
  inputSchema: schema({ ...target, wait_seconds: { type: 'integer', minimum: 0, maximum: STATUS_WAIT.max, description: `Default ${STATUS_WAIT.default}.` } }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } };

// ctx (index.mjs): the deps it uses, the API client, the price table (and its getter, for what it holds now) and
// the files-moved line told once.
export function statusTool(ctx) {
  const { paths, sshCheck, sleep, now, api, prices, table, tellMove } = ctx;
  const statusLookup = () => api.me().then(me => ({ ...recoveryOf(me), ...updateNotice(me) }), () => ({}));

  function readyResult(app, entry) {
    const audience = new URL(app.url).host;
    const when = now();             // one timestamp for the command and the folder it names
    const trash = trashFolder(when);
    const way = deployWith({ host: ctx.host || HOST, programs: ctx.programs || PLATFORM.programs });
    const result = {
      ready: true,
      app: { app_id: app.app_id, name: app.name, subdomain: app.subdomain, status: app.status, ...visibility(app), ...sizeOf(app, table()) },
      ...healthOf(app),
      url: app.url, dashboard_url: dashboardFor(app.app_id),
      ssh_alias: alias(entry.subdomain), ssh: sshCommand(entry.subdomain), rsync: rsyncCommand(entry.subdomain, when),
      trash: { folder: trash, set_aside: `ls -A ${trash}`, kept: TRASH_KEPT,
        note: 'What this rsync replaces or removes on the VM goes to this folder. Use the command for one sync only: call doorway_status again before the next one.' },
      vm: { source: VM_SOURCE_DIR, data: VM_DATA_DIR, deploy: `cd ${VM_SOURCE_DIR} && bash deploy.sh`, restart: VM_RESTART, health: VM_HEALTH, logs: '/srv/app/logs/<line>.log' },
      identity_note: { header: IDENTITY_HEADER, issuer: IDENTITY_ISSUER, audience, jwks_url: `https://${audience}/__doorway/jwks.json` },
    };
    // The tools path has no rsync command and no trash folder for it: doorway_sync makes its own for each copy.
    if (way === 'tools') { delete result.rsync; delete result.trash; }
    // Where the AI tool's own shell can't reach the server, the rest of the shell text goes too (no ssh command or alias,
    // no deploy, restart or health command, no log path): doorway_sync and doorway_run take the subdomain and know them,
    // and the skill reads only deploy_with and identity_note here. Of vm, the two folders the app is built around stay.
    // A Claude Code without rsync still has a shell that reaches the server, so it keeps them.
    if (way === 'tools' && (ctx.host || HOST)?.shellReachesServer === false) {
      delete result.ssh; delete result.ssh_alias;
      result.vm = { source: result.vm.source, data: result.vm.data };
    }
    return { ...result, deploy_with: way };
  }

  async function doorway_status(args = {}, progress = () => {}) {
    const recovery = statusLookup();
    const result = await appStatus(args, progress);
    return { ...result, ...(await recovery) };
  }

  async function appStatus({ subdomain, app_id, wait_seconds = STATUS_WAIT.default } = {}, progress = () => {}) {
    if (!subdomain && !app_id) {
      const [{ apps = [] }, sizes] = await Promise.all([api.catalog(), prices()]);
      return { apps: apps.map(a => ({ app_id: a.app_id, name: a.name, subdomain: a.subdomain, status: a.status, url: a.url, dashboard_url: dashboardFor(a.app_id),
        ...visibility(a), ...sizeOf(a, sizes), ...healthOf(a) })), dashboard_url: dashboardFor() };
    }
    const deadline = endBy(Date.now() + statusWait(wait_seconds) * 1000);     // or the end of a limited call's time
    const listed = await findApp(api, { subdomain, appId: app_id });
    await prices();
    let note = 'The VM is still starting.';
    let resynced = false;
    for (;;) {
      const app = await api.app(listed.app_id);
      if (app.status === 'failed' || app.status === 'deleting') return { ready: false, status: app.status, message: `The app is ${app.status}. Check the dashboard.`, dashboard_url: dashboardFor(app.app_id) };
      const message = settled(app);
      if (message) {
        return { ready: false, status: app.status, message, dashboard_url: dashboardFor(app.app_id),
          next: app.status === 'deleted' ? 'Tell the owner this message. Don\'t offer to redeploy into this app: only Undo on the dashboard brings it back.' : 'Tell the owner this message. Don\'t sync or deploy to this app.' };
      }
      if (app.status === 'resizing') note = resizingNote(app);     // a size change: it comes back in a minute or two
      const entry = app.status === 'ready' ? hostEntry(app) : null;
      if (entry) {
        // An older session may have written the old folder again since the start: take its apps first.
        try { tellMove(settleFiles(paths)); } catch (e) { tellMove(`Couldn't take the apps an older Doorway session saved in its old folder (${e?.message || e}); they are where they were.`); }
        saveHost(paths, entry);
        // 30 seconds, or what is left of a limited call (none left: not checked now, so the call says to call again).
        const sshLimit = within(30000);
        const ssh = sshLimit > 0 ? await sshCheck(alias(entry.subdomain), paths.sshConfig, sshLimit) : false;
        if (ssh === true) return readyResult(app, entry);
        // ssh won't use a key that other accounts can read: waiting won't change it, so it is said at once (the layer's sentence).
        if (ssh === 'unprotected') return { ready: false, status: app.status, message: PLATFORM.files.unprotectedKeyLine, dashboard_url: dashboardFor(app.app_id) };
        if (ssh === 'refused' && !resynced) {
          resynced = true;     // the VM may have missed a copy of the access list: ask for a fresh one, once
          await api.resync().catch(() => {});
        }
        note = ssh === 'refused' ? `The VM is up but did not accept this laptop's key yet. ${BRAND} copied the access list to it again, and the VM reads it every minute.` : 'The VM is up but SSH did not answer yet.';
      }
      if (Date.now() + 10000 > deadline) return { ready: false, status: app.status, message: `${note} Call doorway_status again.`, url: app.url, dashboard_url: dashboardFor(app.app_id), ...sizeOf(app, table()), ...healthOf(app) };
      progress(`${app.status}: ${note}`);
      await sleep(10000);
    }
  }

  return doorway_status;
}
