// cli-plugin/plugin/lib/tools/keys.mjs
// doorway_keys: the provider key NAMES Doorway holds for an app, and the local .env names it doesn't have yet.

import { findApp } from '../api.mjs';
import { dashboardFor } from '../constants.mjs';
import { envKeyNames } from '../inspect.mjs';
import { toolProjectFolderLater } from '../project.mjs';
import { TOOL_NAMES } from '../tool-names.mjs';
import { recoveryOf, schema, target } from './shared.mjs';

export const KEYS = { name: TOOL_NAMES[4], title: 'Key names',
  description: 'List the provider key NAMES Doorway holds for an app, and the names in local .env files that Doorway does not have yet. Never returns values. Owners add or change values only in the dashboard.',
  inputSchema: schema({ ...target, project_dir: { type: 'string' } }),
  annotations: { readOnlyHint: true, openWorldHint: true } };

// ctx (index.mjs): the project folder the AI tool gave and the API client.
export function keysTool(ctx) {
  const { api } = ctx;
  // For a tool that reads /v1/me for nothing else. Never throws: a failed lookup must not break the tool.
  const recoveryLookup = () => api.me().then(recoveryOf, () => ({}));

  return async function doorway_keys({ subdomain, app_id, project_dir } = {}) {
    const root = await toolProjectFolderLater(ctx, project_dir);   // refused before anything is read or asked (project.mjs)
    const recovery = recoveryLookup();
    const app = await findApp(api, { subdomain, appId: app_id });
    const { names = [] } = await api.keyNames(app.app_id);
    const local = envKeyNames(root).keys.filter(k => k.usable).map(k => k.name);
    return { app: app.subdomain, names, in_local_env_not_in_doorway: local.filter(n => !names.includes(n)),
      add_or_change_at: dashboardFor(app.app_id), note: 'Values are added only in the dashboard. Never ask for one in chat.', ...(await recovery) };
  };
}
