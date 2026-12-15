// cli-plugin/plugin/lib/tools/inspect.mjs
// doorway_inspect: describe the local project for the plan (inspect.mjs does the reading), with its suggested
// address, what it costs a month and the owner's apps.

import { ApiError } from '../api.mjs';
import { BRAND, APPS_DOMAINS, CLI, DASHBOARD_URL, SETTINGS, SUBDOMAIN_RE, appUrl, appsDomain } from '../constants.mjs';
import { creationSnapshot } from '../creation.mjs';
import { blocked, clearInspection, creationEligibility } from './eligibility.mjs';
import { selectFolder } from './folders.mjs';
import { reviewInput } from './review.mjs';
import { HOST } from '../host/index.mjs';
import { inspectProject } from '../inspect.mjs';
import { toolProjectFolderLater } from '../project.mjs';
import { TOOL_NAMES } from '../tool-names.mjs';
import { SIZE_CHANGES, SIZE_NAMES, costOf, domainInput, recoveryOf, schema, visibility } from './shared.mjs';

// The description; its last sentence is the host's own when it has one (the desktop extension: it has no skill that
// says when to call), and the frozen one everywhere else.
export const inspectDescription = (layer = HOST) => 'Follow folder.next first. Require creation.allowed for a new app. For an existing app verify its URL and visibility. Describe the local project for a Doorway deploy: runtime, start command, existing Procfile and deploy.sh, whether a /health route exists, how it binds its port, key NAMES found in .env files (never values), local data folders, a suggested name, subdomain, size and address (suggestion.url, on this Doorway\'s apps_domain), and the owner\'s existing apps. When the project looks like it needs what the beta can\'t do (inbound webhooks, an API other websites call, public pages), the result starts with beta_limits: tell the owner beta_limits.tell_the_owner before the plan. It never stops a deploy. When the project\'s identity helper or Procfile names an issuer that isn\'t this Doorway\'s sign-in, the result has other_issuer: name that change in the plan (or in the redeploy question), and only after the owner\'s yes, while you prepare the app, do what other_issuer.fix says and tell the owner other_issuer.tell_the_owner in one line. With issuer_search_incomplete, it may not have read every source file: run its search before the plan. ' + (layer.words?.inspectWhen ?? (layer.planReview ? 'Inspect first. For deployment only, call again with review to get one interactive decision. Never repeat the question in chat.' : 'Call once, before writing the plan.'));

export const INSPECT = { name: TOOL_NAMES[1], title: 'Inspect this project',
  description: inspectDescription(HOST),
  inputSchema: schema({ project_dir: { type: 'string', description: HOST.words.projectDirDefault }, ...domainInput,
    ...(HOST.planReview ? reviewInput : {}) }),
  annotations: { readOnlyHint: true, openWorldHint: false } };

// project_app: the app the Procfile names (procfile.app_host), looked up in ALL of the account's apps, not only the 20
// your_apps shows. all is null when not signed in. account: the signed-in account's address, as doorway_login's
// signed_in result already gives it to the AI, or null.
const urlHost = u => { try { return new URL(u).hostname.toLowerCase().replace(/\.$/, ''); } catch { return null; } };
export const SIGNED_OUT_NEXT = 'Sign in with doorway_login, then call doorway_inspect again before proposing a new app or update.';
export const ELSEWHERE_NEXT = 'Tell the owner tell_the_owner with every step in it, also "Not you? Sign out", and end your turn, before any plan. Don\'t offer to copy this project into another app of this account: that replaces what runs there. If the owner said not to make a new app, say nothing about a new app. Otherwise you may add one sentence: if the app at project_app.url is not theirs, they can ask you for a new app for this project. Give no name and no price for it. Plan a new app only when the owner asks for one. If the owner wants a new app, or names another app of this account as this project\'s app, say in the plan or the redeploy question that the Procfile\'s DOORWAY_APP_HOST must change to that app\'s host first. After the owner switched accounts, call doorway_login, then call doorway_inspect one more time: the new account has other apps.';
export function projectApp(host, all, layer = HOST, account = null) {
  const url = `https://${host}`;
  if (!all) return { url, next: SIGNED_OUT_NEXT };
  const mine = all.find(a => urlHost(a.url) === host);
  if (mine?.status === 'deleted' || mine?.status === 'deleting') {
    return { url: mine.url, app_id: mine.app_id, name: mine.name, status: mine.status, in_your_apps: true,
      ...(mine.destroy_after ? { reserved_until: mine.destroy_after } : {}),
      next: 'This project names a deleted app. Its address stays reserved during the undo period. ' +
        'If the owner asked to start fresh, propose a new private app at an available address, including the startup address change. ' +
        'Otherwise ask once whether to restore the previous app in the dashboard or start fresh. Do not restore, reuse old access or copy old data automatically.' };
  }
  if (mine) return { url: mine.url, name: mine.name, subdomain: mine.subdomain, status: mine.status, ...visibility(mine), in_your_apps: true };
  // A historic address is only a hint. Require this account's canonical URL and the same single slug.
  const [slug, ...labels] = host.split('.');
  const previous = labels.join('.');
  if (SUBDOMAIN_RE.test(slug) && (SETTINGS.app_host_aliases.includes(previous) ||
      (APPS_DOMAINS.length > 1 && APPS_DOMAINS.includes(previous)))) {
    // A slug is unique across all zones. Only the exact URL returned by this account is canonical.
    const current = all.find(a => a.subdomain === slug && APPS_DOMAINS.some(domain => a.url === appUrl(slug, domain)));
    if (current && ['deleted', 'deleting'].includes(current.status)) {
      return { ...projectApp(urlHost(current.url), all, layer, account), previous_url: url };
    }
    if (current) return {
      url: current.url, name: current.name, subdomain: slug, status: current.status, ...visibility(current), in_your_apps: true, previous_url: url,
      next: `Explain that the Procfile names ${url} and the account lists ${current.url}. Include the Procfile host and any other_issuer edits in the redeploy question. ` +
        `After approval, set DOORWAY_APP_HOST to ${urlHost(current.url)} before copying. Coordinate removal of any legacy identity setting with the operator.`,
    };
  }
  // The dashboard's own words (backend pages: the section "Laptops", its button "Remove", which asks for a passkey).
  const dash = `open the ${BRAND} dashboard at ${DASHBOARD_URL} with the account this laptop uses now and, under Laptops, press Remove for this laptop (it asks for your passkey)`;
  const how = layer.terminalCommand ? `run ${CLI} logout in a terminal, or ${dash}` : dash;
  const which = typeof account === 'string' && account ? ` (${account})` : '';
  return { url, in_your_apps: false,
    tell_the_owner: `This project's Procfile names the app at ${url}, but that app is not in the ${BRAND} account this laptop is signed in to${which}. It may belong to another ${BRAND} account, it may have been deleted, or the project may have come with this address from somewhere else, such as a template. To use another account, ${how}. Then ask me to sign in again. On the approval page, choose "Not you? Sign out" and approve with the account that owns the app.`,
    next: ELSEWHERE_NEXT };
}

// ctx (index.mjs): the project folder the AI tool gave, the API client, the credential's getter and the price table.
export function inspectTool(ctx) {
  const { api, getCredential, prices } = ctx;

  return async function doorway_inspect({ project_dir, apps_domain, review, review_id } = {}, progress, request) {
    if (review !== undefined || review_id !== undefined) {
      if (!ctx.review) throw new Error('Interactive review is unavailable. No changes were made.');
      return ctx.review.request({ project_dir, apps_domain, review, review_id }, request,
        options => doorway_inspect(options, progress, request));
    }
    const inspection = clearInspection(ctx, { inspecting: true });
    const domain = appsDomain(apps_domain);
    const root = await toolProjectFolderLater(ctx, project_dir);   // refused before anything is read (project.mjs)
    const folder = selectFolder(root);
    let me = null, signedIn = false, all = null;
    if (await getCredential()) {
      try {
        me = await api.me();
        signedIn = typeof me?.email === 'string' && me.email.trim() ? true : null;
      } catch (err) {
        signedIn = err instanceof ApiError && err.status === 401 ? false : null;
      }
      if (signedIn) {
        try {
          const list = (await api.catalog()).apps;
          if (Array.isArray(list) && list.every(app => app && typeof app.app_id === 'string')) all = list;
        } catch { /* An app-list outage says nothing about the sign-in. */ }
      }
    }
    const account = creationEligibility(me);
    if (signedIn === false) account.creation = blocked('signed_out', `Sign in to ${BRAND} first.`, 'Call doorway_login.');
    if (signedIn && !all) account.creation = blocked('apps_unavailable', `${BRAND} couldn’t load your apps. Try again.`,
      'Retry doorway_inspect before any plan. Do not repeat sign-in.');
    const apps = all?.slice(0, 20).map(a => ({ app_id: a.app_id, name: a.name, subdomain: a.subdomain, status: a.status, url: a.url, ...visibility(a) })) ?? null;
    const common = { apps_domain: domain, ...(APPS_DOMAINS.length > 1 ? { apps_domains: APPS_DOMAINS } : {}),
      signed_in: signedIn, your_apps: apps, ...recoveryOf(me) };
    if (folder) return { ...common, project_dir: root, folder, next: folder.next, waitlisted: account.waitlisted,
      creation: blocked('project_required', folder.tell_the_owner || 'Choose the existing app folder.', folder.next) };
    const email = me?.email;
    let snapshot;
    if (account.creation.allowed || (ctx.review && all?.length)) {
      try { snapshot = creationSnapshot(root); }
      catch {
        if (account.creation.allowed) account.creation = blocked('project_unverified', `${BRAND} couldn’t verify this folder. Check the project and try again.`);
      }
    }
    const result = inspectProject(root, { email });
    // A deleted app still holds its name across every app domain. Only change a suggestion.
    if (all?.some(app => app.subdomain === result.suggestion.subdomain)) {
      const base = result.suggestion.subdomain.slice(0, 26).replace(/-+$/, '');
      const taken = new Set(all.map(a => a.subdomain));
      let n = 2;
      while (taken.has(base + '-' + n)) n++;
      result.suggestion.subdomain = base + '-' + n;
    }
    result.suggestion.url = appUrl(result.suggestion.subdomain, domain);      // the address the plan names
    const sizes = account.creation.allowed ? await prices({ refresh: true }) : null;
    const { size, disk_gb } = result.suggestion;
    const cost = costOf(sizes, size, disk_gb);
    if (ctx.inspection !== inspection) throw new Error('The account or project changed. Check this app again before proposing a plan.');
    if (cost) {
      ctx.inspectedSnapshot = snapshot;
      ctx.inspectedOwner = me.user_id;
      ctx.inspectedDomain = domain;
      ctx.inspectedProject = root;
      ctx.quotedPrices = sizes;
      const memory = sizes.sizes.find(s => s.size === size).memory_gib;
      result.suggestion.today = '$0 today in beta';
      result.suggestion.monthly = cost.text;
      result.suggestion.server_summary = `${SIZE_NAMES[size]} VM · ${memory} GB memory · ${disk_gb} GB storage · ` +
        `$${cost.usd_month.toFixed(2)}/month estimated plus traffic · Free during beta`;
      result.prices = { sizes: Object.fromEntries(sizes.sizes.map(s => [s.size, { memory_gib: s.memory_gib, usd_month: s.usd_month }])),
        disks: Object.fromEntries(sizes.disks.map(d => [d.disk_gb, d.usd_month])), fixed_usd_month: sizes.fixed_usd_month,
        note: 'A month in all is the size\'s price, the disk\'s and the fixed part. ' + SIZE_CHANGES };
    }
    if (account.creation.allowed && !result.suggestion.server_summary) {
      account.creation = blocked('pricing_unavailable', `${BRAND} couldn’t verify the current price. Try again.`, 'Retry doorway_inspect before approval.');
    }
    if (!account.creation.allowed && signedIn !== false) delete result.suggestion;
    const project = result.procfile.app_host && projectApp(result.procfile.app_host, all, ctx.host || HOST, email);
    if (project && !all && signedIn !== false) project.next = account.creation.next;
    const report = { ...result, ...common, ...account,
      ...(project ? { project_app: project } : {}),
      ...(!account.creation.allowed ? { next: account.creation.next } : {}),
      ...(account.creation.allowed || project?.in_your_apps ? {
        doorway_adds: ['Procfile', 'deploy.sh', '/health'].filter(f => (f === 'Procfile' ? !result.procfile.exists : f === 'deploy.sh' ? !result.deploy_sh.exists : !result.health_route)),
      } : {}) };
    if (signedIn && all && me.user_id && snapshot) {
      ctx.review?.observe({ report, owner: me.user_id, all, root, snapshot, sizes });
    }
    return report;
  };
}
