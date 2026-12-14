// cli-plugin/plugin/lib/tools/create.mjs
// doorway_create_app: create the app and launch its VM, after the owner approved the plan, and say plainly why the
// backend refused one.

import { ApiError, REDIRECTED } from '../api.mjs';
import { CreationError, creationRecords, createOrRecover } from '../creation.mjs';
import { creationEligibility } from './eligibility.mjs';
import { BRAND, APPS_DOMAIN, CLI, DISK_SIZES, SIZES, SUBDOMAIN_RE, appsDomain, dashboardFor } from '../constants.mjs';
import { HOST } from '../host/index.mjs';
import { TOOL_NAMES } from '../tool-names.mjs';
import { SIZE_CHANGES, costOf, domainInput, schema } from './shared.mjs';

// What doorway_create_app says for each 409 the backend sends: the backend's own words when it sent
// some (else the first text here), then what Claude asks the owner. An unknown 409 keeps the old words.
const DASHBOARD = dashboardFor();
const REFUSED = {
  create_conflict: ['This address or creation request is already in use.', 'Check the original app on the dashboard. An update requires separate approval. Do not copy files or create another app.'],
  subdomain_taken: ['That address is already taken.', 'Suggest another subdomain and ask the owner.'],
  app_deleted: ['The owner deleted the app at this address. It can be brought back with Undo on the dashboard for a few days.',
    `Ask the owner whether to Undo the delete on the dashboard (${DASHBOARD}) or to use another subdomain. Don't deploy into the deleted app.`],
  app_limit: [`The owner has as many apps as ${BRAND} allows. Apps they deleted don't count.`,
    `Tell the owner, and ask whether they want to delete an app they no longer need on the dashboard (${DASHBOARD}) first. Then call doorway_create_app again.`],
  backup_passkey_needed: ['The owner\'s passkey is only on one device.',
    `Ask the owner to add a second passkey on the dashboard (${DASHBOARD}), so losing one device doesn't lock them out. Then call doorway_create_app again with the same arguments.`],
  recovery_pending: [`A recovery of this ${BRAND} account is waiting, so no new app can be made until it finishes or is cancelled.`,
    `Tell the owner. If they didn't ask to recover the account, they cancel it now: ${HOST.terminalCommand ? `${CLI} recovery cancel in a terminal, or ` : ''}their old passkey on the dashboard (${DASHBOARD}).`],
  size_limit: [`${BRAND} limits how big an owner's apps can be.`,
    'Tell the owner, and ask whether to use a smaller size or disk. Then call doorway_create_app again with what they choose.'],
};

// A 403 waitlisted (0.8.0, step 4, part 7b): no admin has let the owner in yet, so the backend
// created and reserved nothing. Their account opens when an admin runs the waitlist script, and they get
// an email then. Only POST /v1/apps is closed: signing in, passkeys and existing apps all work.
const WAITLISTED = [`The owner's ${BRAND} account is on the waitlist, so no app can be created yet.`,
  `Tell the owner in one line that ${BRAND} emails them when their account is opened. Nothing was created. ` +
  "Don't call doorway_create_app again until they say their account is open."];

// The words in the brackets of "didn't finish": a timeout, a redirect in Doorway's place, a lost connection (or an
// answer that was cut off), or Doorway's own code for a 5xx.
const whyUnfinished = e => (e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'no answer in time'
  : e?.message === REDIRECTED ? `a redirect in ${BRAND}'s place` : e instanceof TypeError ? 'connection lost'
  : e instanceof ApiError ? e.code || `${BRAND} error ${e.status}` : e?.code || e?.name || 'error');

const sentence = text => (/[.!?]$/.test(text) ? text : `${text}.`);

export const CREATE = { name: TOOL_NAMES[2], title: 'Create the Doorway app',
  description: 'Create the app and launch its VM, with the size and data disk the owner approved. ' + (HOST.planReview ? 'Use create_args from the approved interactive review. Never ask for that approval again.' : 'Call only after the owner approved the plan in this conversation, with approved: true.') + ' Returns the app URL, its size, memory_gib, disk_gb and monthly cost; then call doorway_status until ready. Size and disk changes later happen on the dashboard, under Change size: no tool here changes them. An owner still on Doorway\'s waitlist gets an error that says so: tell them, and don\'t retry.',
  inputSchema: schema({ name: { type: 'string', minLength: 1, maxLength: 60 }, subdomain: { type: 'string', pattern: SUBDOMAIN_RE.source },
    size: { type: 'string', enum: Object.keys(SIZES) },
    disk_gb: { type: 'integer', enum: DISK_SIZES, description: 'GB of data disk for /srv/app: 20 (the default), 50 or 100. It can grow later on the dashboard, never shrink.' },
    approved: { type: 'boolean', description: 'True only after the owner said yes to the plan.' }, ...domainInput }, ['name', 'subdomain', 'size', 'approved']),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  // Where the AI tool has a mark for it, the owner is asked before every call of this tool, whatever the permission
  // mode (HOST.alwaysAsk; Claude Code). This is the one tool that starts something that costs money.
  ...(HOST.alwaysAsk ? { _meta: HOST.alwaysAsk } : {}) };

// ctx (index.mjs): the API client and the price table.
export function createTool(ctx) {
  const { api, prices } = ctx;
  const begin = creationRecords(ctx);

  return async function doorway_create_app({ name, subdomain, size, disk_gb = DISK_SIZES[0], apps_domain, approved }) {
    if (approved !== true) throw new Error(ctx.review ? 'Use the approved create_args from the interactive review without asking again.' : 'Show the owner the plan and wait for an explicit yes before creating the app.');
    if (typeof name !== 'string' || !/^[^\x00-\x1f]{1,60}$/.test(name.trim())) throw new Error('name must be 1 to 60 characters');
    if (!SUBDOMAIN_RE.test(String(subdomain))) throw new Error('subdomain must be 3 to 32 lowercase letters, digits and single hyphens, starting with a letter');
    if (!Object.hasOwn(SIZES, size)) throw new Error('size must be small, medium or large');
    if (!Number.isInteger(disk_gb) || !DISK_SIZES.includes(disk_gb)) throw new Error('disk_gb must be 20, 50 or 100');
    const domain = appsDomain(apps_domain);
    if (domain !== (ctx.inspectedDomain ?? APPS_DOMAIN)) {
      throw new Error('The app domain changed. Inspect the chosen address again and confirm a new plan.');
    }
    const project = ctx.inspectedProject;
    const inspection = ctx.inspection;
    const quoted = ctx.quotedPrices;
    const me = await api.me();
    const { creation } = creationEligibility(me);
    if (!creation.allowed) throw new Error(`${creation.tell_the_owner} ${creation.next}`);
    const sizes = await prices({ refresh: true });
    const cost = costOf(sizes, size, disk_gb);
    const approvedCost = costOf(quoted, size, disk_gb);
    if (!cost || (approvedCost && (cost.text !== approvedCost.text || sizes.region !== quoted.region))) {
      throw new Error(`${BRAND} could not verify the price. Check the price and plan again before creating an app.`);
    }
    if (!project || ctx.inspectedProject !== project || ctx.inspection !== inspection ||
        ctx.inspectedOwner !== me.user_id || !approvedCost || quoted !== ctx.quotedPrices) {
      throw new Error('The account or project changed. Inspect the app again and confirm a new plan.');
    }
    const plan = { name: name.normalize('NFKC').trim().replace(/ +/g, ' '), subdomain, size, disk_gb };
    // Keep the pre-upgrade default receipt and request identical. The chosen zone is part of every other plan.
    if (domain !== APPS_DOMAIN) plan.apps_domain = domain;
    const start = () => createOrRecover(api, plan, begin(me.user_id, plan, [sizes.region, cost.text]));
    try {
      const app = ctx.review
        ? await ctx.review.create({ ...plan, domain, owner: me.user_id, region: sizes.region,
            memory_gib: sizes.sizes.find(s => s.size === size).memory_gib, monthly: '$' + cost.usd_month.toFixed(2) }, start)
        : await start();
      const s = (sizes?.sizes || []).find(x => x.size === app.size);
      return { app_id: app.app_id, name: app.name, subdomain: app.subdomain, url: app.url, size: app.size,
        memory_gib: s.memory_gib, disk_gb: app.disk_gb, ...(app.disk_gb_target ? { disk_growing_to: app.disk_gb_target } : {}),
        monthly: cost, status: app.status, visibility: app.visibility,
        dashboard_url: dashboardFor(app.app_id), size_changes: SIZE_CHANGES,
        next: 'Prepare Procfile, deploy.sh and /health, then call doorway_status until ready.' };
    } catch (e) {
      if (e instanceof CreationError) throw e;
      if (e instanceof ApiError && e.code === 'passkey_required') throw new Error('The owner has no passkey yet. Call doorway_login and let them finish the browser page.');
      if (e instanceof ApiError && e.status === 403 && e.code === 'waitlisted') throw new Error(`${sentence(e.said || WAITLISTED[0])} ${WAITLISTED[1]}`);
      if (e instanceof ApiError && e.status === 409 && Object.hasOwn(REFUSED, e.code)) {
        const [fallback, ask] = REFUSED[e.code];
        throw new Error(`${sentence(e.said || fallback)} ${ask}`);
      }
      if (e instanceof ApiError && e.status === 409) throw new Error(`That subdomain is taken or not allowed (${e.code}). Suggest another and ask the owner.`);
      if (e instanceof ApiError && e.code === 'no_capacity') throw new Error('AWS has no room for a new VM right now. Tell the owner and try again later.');
      // retried false: the call had no time left for the second request (host/limit.mjs).
      if (!(e instanceof ApiError) || e.status >= 500) throw new Error(`${BRAND} couldn't confirm creation (${whyUnfinished(e)})${e.retried === false ? '' : ', even on a second try'}. Check the original app on the dashboard. Do not upload files or create another app. Only retry the same approved plan.`);
      throw e;
    }
  };
}
