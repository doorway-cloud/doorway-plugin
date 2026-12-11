// cli-plugin/plugin/lib/tools/inspect.mjs
// doorway_inspect: describe the local project for the plan (inspect.mjs does the reading), with its suggested
// address, what it costs a month and the owner's apps.

import { APPS_DOMAIN, appUrl } from '../constants.mjs';
import { HOST } from '../host/index.mjs';
import { inspectProject } from '../inspect.mjs';
import { toolProjectFolderLater } from '../project.mjs';
import { TOOL_NAMES } from '../tool-names.mjs';
import { SIZE_CHANGES, costOf, recoveryOf, schema } from './shared.mjs';

export const INSPECT = { name: TOOL_NAMES[1], title: 'Inspect this project',
  description: 'Describe the local project for a Doorway deploy: runtime, start command, existing Procfile and deploy.sh, whether a /health route exists, how it binds its port, key NAMES found in .env files (never values), local data folders, a suggested name, subdomain, size and address (suggestion.url, on this Doorway\'s apps_domain), and the owner\'s existing apps. When the project looks like it needs what the beta can\'t do (inbound webhooks, an API other websites call, public pages), the result starts with beta_limits: tell the owner beta_limits.tell_the_owner before the plan. It never stops a deploy. When the project\'s identity helper or Procfile names an issuer that isn\'t this Doorway\'s sign-in, the result has other_issuer: name that change in the plan (or in the redeploy question), and only after the owner\'s yes, while you prepare the app, do what other_issuer.fix says and tell the owner other_issuer.tell_the_owner in one line. With issuer_search_incomplete, it may not have read every source file: run its search before the plan. Call once, before writing the plan.',
  inputSchema: schema({ project_dir: { type: 'string', description: HOST.words.projectDirDefault } }),
  annotations: { readOnlyHint: true, openWorldHint: false } };

// ctx (index.mjs): the project folder the AI tool gave, the API client, the credential's getter and the price table.
export function inspectTool(ctx) {
  const { api, getCredential, prices } = ctx;

  return async function doorway_inspect({ project_dir } = {}) {
    const root = await toolProjectFolderLater(ctx, project_dir);   // refused before anything is read (project.mjs)
    let email = null, apps = null, recovery = {};
    if (await getCredential()) {
      try { const me = await api.me(); email = me.email; recovery = recoveryOf(me); apps = ((await api.apps()).apps || []).slice(0, 20).map(a => ({ app_id: a.app_id, name: a.name, subdomain: a.subdomain, status: a.status, url: a.url })); }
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
      doorway_adds: ['Procfile', 'deploy.sh', '/health'].filter(f => (f === 'Procfile' ? !result.procfile.exists : f === 'deploy.sh' ? !result.deploy_sh.exists : !result.health_route)),
      ...recovery };
  };
}
