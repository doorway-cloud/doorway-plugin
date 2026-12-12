// cli-plugin/plugin/lib/tools/inspect.mjs
// doorway_inspect: describe the local project for the plan (inspect.mjs does the reading), with its suggested
// address, what it costs a month and the owner's apps.

import { APPS_DOMAIN, CLI, DASHBOARD_URL, appUrl } from '../constants.mjs';
import { HOST } from '../host/index.mjs';
import { inspectProject } from '../inspect.mjs';
import { toolProjectFolderLater } from '../project.mjs';
import { TOOL_NAMES } from '../tool-names.mjs';
import { SIZE_CHANGES, costOf, recoveryOf, schema } from './shared.mjs';

// The description; its last sentence is the host's own when it has one (the desktop extension: it has no skill that
// says when to call), and the frozen one everywhere else.
// Where asks_after_yes.tell_the_owner goes (skill step 3 says the same).
export const ASKS_AFTER_YES_NEXT = 'Write tell_the_owner word for word as the last line of the plan: after everything else, the beta\'s limits included, ' +
  'and right before the closing question. It does not count toward the 70 words.';
export const inspectDescription = (layer = HOST) => 'Describe the local project for a Doorway deploy: runtime, start command, existing Procfile and deploy.sh, whether a /health route exists, how it binds its port, key NAMES found in .env files (never values), local data folders, a suggested name, subdomain, size and address (suggestion.url, on this Doorway\'s apps_domain), and the owner\'s existing apps. When the project looks like it needs what the beta can\'t do (inbound webhooks, an API other websites call, public pages), the result starts with beta_limits: tell the owner beta_limits.tell_the_owner before the plan. It never stops a deploy. When the project\'s identity helper or Procfile names an issuer that isn\'t this Doorway\'s sign-in, the result has other_issuer: name that change in the plan (or in the redeploy question), and only after the owner\'s yes, while you prepare the app, do what other_issuer.fix says and tell the owner other_issuer.tell_the_owner in one line. With issuer_search_incomplete, it may not have read every source file: run its search before the plan. ' + (layer.words?.inspectWhen ?? 'Call once, before writing the plan.');

export const INSPECT = { name: TOOL_NAMES[1], title: 'Inspect this project',
  description: inspectDescription(HOST),
  inputSchema: schema({ project_dir: { type: 'string', description: HOST.words.projectDirDefault } }),
  annotations: { readOnlyHint: true, openWorldHint: false } };

// project_app: the app the Procfile names (procfile.app_host), looked up in ALL of the account's apps, not only the 20
// your_apps shows. all is null when not signed in. account: the signed-in account's address, as doorway_login's
// signed_in result already gives it to the AI, or null.
const urlHost = u => { try { return new URL(u).hostname.toLowerCase().replace(/\.$/, ''); } catch { return null; } };
export const SIGNED_OUT_NEXT = 'Not signed in, or the account\'s apps could not be read, so it is not known whether this app is in the owner\'s account. After doorway_login says signed_in, call doorway_inspect again before any plan or redeploy question; if it says this again, tell the owner that Doorway could not read the account\'s apps, and end your turn.';
export const ELSEWHERE_NEXT = 'Tell the owner tell_the_owner with every step in it, also "Not you? Sign out", and end your turn, before any plan. Don\'t offer to copy this project into another app of this account: that replaces what runs there. If the owner said not to make a new app, say nothing about a new app. Otherwise you may add one sentence: if the app at project_app.url is not theirs, they can ask you for a new app for this project. Give no name and no price for it. Plan a new app only when the owner asks for one. If the owner wants a new app, or names another app of this account as this project\'s app, say in the plan or the redeploy question that the Procfile\'s DOORWAY_APP_HOST must change to that app\'s host first. After the owner switched accounts, call doorway_login, then call doorway_inspect one more time: the new account has other apps.';
export function projectApp(host, all, layer = HOST, account = null) {
  const url = `https://${host}`;
  if (!all) return { url, next: SIGNED_OUT_NEXT };
  const mine = all.find(a => urlHost(a.url) === host);
  if (mine) return { url: mine.url, name: mine.name, subdomain: mine.subdomain, status: mine.status, in_your_apps: true };
  // The dashboard's own words (backend pages: the section "Laptops", its button "Remove", which asks for a passkey).
  const dash = `open the Doorway dashboard at ${DASHBOARD_URL} with the account this laptop uses now and, under Laptops, press Remove for this laptop (it asks for your passkey)`;
  const how = layer.terminalCommand ? `run ${CLI} logout in a terminal, or ${dash}` : dash;
  const which = typeof account === 'string' && account ? ` (${account})` : '';
  return { url, in_your_apps: false,
    tell_the_owner: `This project's Procfile names the app at ${url}, but that app is not in the Doorway account this laptop is signed in to${which}. It may belong to another Doorway account, it may have been deleted, or the project may have come with this address from somewhere else, such as a template. To use another account, ${how}. Then ask me to sign in again. On the approval page, choose "Not you? Sign out" and approve with the account that owns the app.`,
    next: ELSEWHERE_NEXT };
}

// ctx (index.mjs): the project folder the AI tool gave, the API client, the credential's getter and the price table.
export function inspectTool(ctx) {
  const { api, getCredential, prices } = ctx;

  return async function doorway_inspect({ project_dir } = {}) {
    const root = await toolProjectFolderLater(ctx, project_dir);   // refused before anything is read (project.mjs)
    let email = null, apps = null, all = null, recovery = {};
    if (await getCredential()) {
      try { const me = await api.me(); const list = (await api.apps()).apps || []; email = me.email; recovery = recoveryOf(me); all = list; apps = all.slice(0, 20).map(a => ({ app_id: a.app_id, name: a.name, subdomain: a.subdomain, status: a.status, url: a.url })); }
      catch { /* report signed_in false below */ }
    }
    const result = inspectProject(root, { email });
    result.suggestion.url = appUrl(result.suggestion.subdomain);      // the address the plan names
    const sizes = email ? await prices() : null;
    if (sizes) {               // what the plan says it costs a month, and what the other sizes and disks cost
      const cost = costOf(sizes, result.suggestion.size, result.suggestion.disk_gb);
      if (cost) result.suggestion.monthly = cost.text;
      result.prices = { sizes: Object.fromEntries(sizes.sizes.map(s => [s.size, { memory_gib: s.memory_gib, usd_month: s.usd_month }])),
        disks: Object.fromEntries(sizes.disks.map(d => [d.disk_gb, d.usd_month])), fixed_usd_month: sizes.fixed_usd_month,
        note: 'A month in all is the size\'s price, the disk\'s and the fixed part. ' + SIZE_CHANGES };
    }
    return { ...result, apps_domain: APPS_DOMAIN, signed_in: Boolean(email), your_apps: apps,
      ...(result.procfile.app_host ? { project_app: projectApp(result.procfile.app_host, all, ctx.host || HOST, email) } : {}),
      // The questions the AI tool still asks after the plan's yes, in its own words (a layer without them: none). Built
      // like the other notices (tell_the_owner and next), so the line's place in the plan is said where the line is.
      ...(typeof (ctx.host || HOST).words?.asksAfterYes === 'string' ? { asks_after_yes: { tell_the_owner: (ctx.host || HOST).words.asksAfterYes, next: ASKS_AFTER_YES_NEXT } } : {}),
      doorway_adds: ['Procfile', 'deploy.sh', '/health'].filter(f => (f === 'Procfile' ? !result.procfile.exists : f === 'deploy.sh' ? !result.deploy_sh.exists : !result.health_route)),
      ...recovery };
  };
}
