// One in-memory review per MCP session. Inspection supplies the trusted facts.
// No URL, cost, visibility, approval flag or browser destination comes from the model.
import { randomUUID } from 'node:crypto';
import { APPS_DOMAIN, APPS_DOMAINS, BRAND, DISK_SIZES, SUBDOMAIN_RE, appUrl } from '../constants.mjs';
import { CreationError, creationSnapshot } from '../creation.mjs';
import { HOST } from '../host/index.mjs';
import { toolProjectFolder } from '../project.mjs';
import { costOf, SIZE_NAMES } from './shared.mjs';

const lineList = { type: 'array', maxItems: 16, items: { type: 'string', minLength: 1, maxLength: 240 } };
export const reviewInput = {
  review: {
    type: 'object', additionalProperties: false,
    description: 'Only on a direct deployment request, after inspection. Open the sole ' +
      (HOST.browserReview ? 'browser' : 'interactive') + ' approval for the exact plan. Never ask again in chat.',
    required: ['kind', 'description', 'changes'],
    properties: {
      kind: { type: 'string', enum: ['create', 'update'] },
      description: { type: 'string', minLength: 1, maxLength: 100 },
      changes: { ...lineList, description: 'List every proposed file and change by purpose. No credentials, code or links.' },
      warnings: lineList, app_id: { type: 'string', description: 'Required for an update. Use the exact existing account app ID.' },
      name: { type: 'string' }, subdomain: { type: 'string' }, size: { type: 'string', enum: Object.keys(SIZE_NAMES) },
      disk_gb: { type: 'integer', enum: DISK_SIZES },
    },
  },
  review_id: { type: 'string', description: 'Wait for an existing review. Use this instead of review, with the same project_dir.' },
};

const invalid = () => new Error('This plan does not match a verified inspection. Check the app and its current settings first.');
const missing = () => new CreationError('No matching approved plan. Check the original review and target. Use doorway_inspect with review for a new plan. Never repeat a chat approval.');
const canceled = () => ({ status: 'canceled', next: 'Stop. Nothing was approved. Do not reopen review unless the owner asks.' });
// Neither exceptions nor client-provided strings should reach the chat. In particular an
// opener error can contain the private URL that can make a decision on this review.
const issues = {
  browser_unavailable: 'The review couldn’t open. Check that your default browser can open local pages, then ask me to retry.',
  form_unavailable: 'The chat couldn’t show the review. Reconnect the plugin, then ask me to retry.',
  timed_out: 'The review expired. Ask me to open a fresh review when you’re ready.',
  interrupted: 'The review was interrupted. Ask me to retry when you’re ready.',
  invalid_plan: 'I couldn’t verify the plan. Ask me to check the app and prices again.',
  invalid_reply: 'I couldn’t verify the review response. Ask me to open a fresh review.',
  review_unavailable: 'The review failed. Ask me to retry.',
};
function failed(reason) {
  if (!Object.hasOwn(issues, reason)) reason = 'review_unavailable';
  return { status: 'failed', reason, tell_the_owner: issues[reason] + ' Nothing was deployed.',
    next: 'Show tell_the_owner and stop. Do not say the owner canceled. Only on their request, inspect again without review before retrying. Never ask for approval in chat.' };
}
const unsafe = /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069]|(?:https?|file|javascript|data):|\]\(/i;
function line(text, limit = 240) {
  if (typeof text !== 'string' || !text.trim() || text.length > limit || unsafe.test(text)) {
    throw new Error('Use short, single-line descriptions without links or control characters.');
  }
  return text.trim();
}
function lines(values) {
  if (!Array.isArray(values) || values.length > 16) throw invalid();
  return [...new Set(values.map(item => line(item)))];
}
const key = value => JSON.stringify(value);
const price = (options, size, disk) => options.find(o => o.size === size && o.disk_gb === disk);
function optionsFor(table) {
  const rows = [];
  for (const { size, memory_gib } of table?.sizes ?? []) {
    for (const disk_gb of DISK_SIZES) {
      const cost = costOf(table, size, disk_gb);
      if (cost) rows.push({ size, memory_gib, disk_gb, monthly: '$' + cost.usd_month.toFixed(2) });
    }
  }
  return rows;
}

function prepare(ctx, inspection, draft) {
  if (!draft || Object.keys(draft).some(k => !Object.hasOwn(reviewInput.review.properties, k))) throw invalid();
  const { report, root, all, sizes } = inspection;
  const { kind } = draft;
  const description = line(draft.description, 100);
  const changes = lines(draft.changes);
  const warnings = lines(draft.warnings ?? []);
  if (!changes.length && kind === 'create') throw invalid();
  if (!changes.length) changes.push('Deploy the current code without editing project files.');
  const safety = HOST.denyRules.notice(HOST.denyRules.file(ctx.paths))?.deny_rules?.in_the_plan;
  if (safety && !changes.includes(safety)) changes.push(safety);
  if (report.local_data?.length) warnings.push('Local data stays on this computer unless you explicitly request a transfer.');
  if (report.beta_limits?.tell_the_owner) warnings.push(report.beta_limits.tell_the_owner);
  if (report.other_issuer) warnings.push('The sign-in configuration must change to match this environment.');
  const common = { kind, folder: line(root, 1024), description, changes, safety, warnings: [...new Set(warnings)], options: [], domains: [] };
  if (kind === 'update') {
    const app = all.find(a => a.app_id === draft.app_id);
    if (!app || !app.app_id || app.status !== 'ready' || !['private', 'google_signup'].includes(app.visibility) ||
        !SUBDOMAIN_RE.test(app.subdomain) || !APPS_DOMAINS.some(d => appUrl(app.subdomain, d) === app.url) ||
        ['name','size','disk_gb','subdomain'].some(k => k in draft)) throw invalid();
    if (app.signup_suspended) warnings.push('Public signup is suspended. This update keeps the current access settings.');
    return { ...common, name: line(app.name, 100), app_id: app.app_id, url: app.url, subdomain: app.subdomain,
      visibility: app.visibility === 'private' ? 'private' : 'public', suspended: Boolean(app.signup_suspended),
      warnings: [...new Set(warnings)], size: app.size, disk_gb: app.disk_gb };
  }
  const suggestion = report.suggestion;
  if (kind !== 'create' || !report.creation.allowed || !suggestion || !sizes || draft.app_id !== undefined) throw invalid();
  const name = line(draft.name ?? suggestion.name, 60).normalize('NFKC').replace(/ +/g, ' ');
  const subdomain = draft.subdomain ?? suggestion.subdomain;
  if (typeof subdomain !== 'string' || !SUBDOMAIN_RE.test(subdomain) || all.some(app => app.subdomain === subdomain)) throw invalid();
  const options = optionsFor(sizes);
  const chosen = price(options, draft.size ?? suggestion.size, draft.disk_gb ?? suggestion.disk_gb);
  if (!chosen) throw invalid();
  return { ...common, name, subdomain, visibility: 'private', url: appUrl(subdomain, report.apps_domain),
    today: suggestion.today, ...chosen, options, domains: APPS_DOMAINS };
}

function form(plan) {
  const create = plan.kind === 'create';
  const yes = create ? 'Approve and deploy' : 'Approve update';
  const message = [
    create ? 'Approval needed · Nothing has been deployed yet.' : 'Approval needed · Your current app is unchanged.',
    (create ? 'Deploy ' : 'Update ') + plan.name + ' with ' + BRAND + '?',
    'App · ' + plan.description, 'Folder · ' + plan.folder,
    'Access · ' + (plan.visibility === 'private' ? 'Private, invitation only' : plan.suspended ? 'Public, signup suspended' : 'Public with Google sign-in') + (create ? '' : ' (unchanged)'),
    (create ? 'Proposed address · ' : 'Current address · ') + new URL(plan.url).hostname,
    ...(create ? ['Server · ' + SIZE_NAMES[plan.size] + ' VM · ' + plan.memory_gib + ' GB memory · ' + plan.disk_gb + ' GB storage',
      'Cost · ' + plan.today + ' · Estimated ' + plan.monthly + '/month plus traffic after beta'] : ['Existing server and plan unchanged.']),
    ...plan.changes.map(c => 'Change · ' + c), ...plan.warnings.map(w => 'Note · ' + w),
  ].join('\n');
  return { message, requestedSchema: { type: 'object', properties: {
    decision: { type: 'string', title: 'Your decision', enum: [yes, 'Change plan', 'Cancel'] },
  }, required: ['decision'] } };
}

async function ask(plan, ctx, elicit, signal, openedBrowser) {
  if (!HOST.browserReview && elicit) {
    const question = form(plan);
    const result = await elicit(question, signal);
    if (result?.action !== 'unsupported') {
      if (result?.action === 'decline' || result?.action === 'cancel') return { decision: 'cancel' };
      if (result?.action === 'failed') return { decision: 'failed', reason: result.reason };
      if (result?.action !== 'accept') return { decision: 'failed', reason: 'invalid_reply' };
      const value = result.content?.decision;
      if (value === 'Change plan') return { decision: 'change' };
      if (value === 'Cancel') return { decision: 'cancel' };
      if (value === question.requestedSchema.properties.decision.enum[0]) return { decision: 'approve' };
      return { decision: 'failed', reason: 'invalid_reply' };
    }
  }
  // A non-interactive host cannot approve. Never treat a transport failure or
  // dismissing a native form as the user's consent to open another prompt.
  if (signal.aborted) return { decision: 'failed', reason: 'interrupted' };
  const { reviewWindow } = await import('../approval-window.mjs');
  openedBrowser();
  return reviewWindow(plan, { openUrl: ctx.openUrl, signal, timeoutMs: 300_000 });
}

function selected(plan, response) {
  if (response?.decision === 'change') {
    const target = plan.domains.includes(response.apps_domain) ? { apps_domain: response.apps_domain,
      size: response.size, disk_gb: response.disk_gb } : {};
    return { status: 'changes_requested', ...target, next: target.apps_domain
      ? 'Inspect the requested domain and review only the revised plan. Do not create or edit yet.'
      : 'Ask only what to change. Review the revised plan before making changes.' };
  }
  if (response?.decision === 'cancel') return canceled();
  if (response?.decision === 'failed') return failed(response.reason);
  if (response?.decision !== 'approve') return failed('invalid_reply');
  const next = 'The owner approved this plan. Continue now without another approval question. Do not show an app link until health passes.';
  if (plan.kind === 'update') return { status: 'approved', app_id: plan.app_id, url: plan.url, next };
  const domain = plan.url.slice(('https://' + plan.subdomain + '.').length);
  const chosen = price(plan.options, response.size ?? plan.size, response.disk_gb ?? plan.disk_gb);
  if (!chosen || (response.apps_domain && domain !== response.apps_domain)) return failed('invalid_reply');
  const create_args = { name: plan.name, subdomain: plan.subdomain, size: chosen.size, disk_gb: chosen.disk_gb,
    ...(domain === APPS_DOMAIN ? {} : { apps_domain: domain }), approved: true };
  return { status: 'approved', create_args, next };
}

// Wait briefly for the browser so the client can poll past its individual call limit.
function waitFor(entry, signal) {
  if (entry.controller.signal.aborted) return Promise.resolve(failed('interrupted'));
  if (entry.result) return Promise.resolve(entry.result);
  if (signal?.aborted) return Promise.resolve(failed('interrupted'));
  return new Promise(resolve => {
    const finish = value => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve(value);
    };
    const stop = () => { entry.controller.abort(); finish(failed('interrupted')); };
    const timer = setTimeout(() => finish({ status: 'pending', review_id: entry.id,
      next: 'Wait for the existing browser review. Call doorway_inspect with review_id and the same project_dir. Do not start a new review or ask in chat.' }), 15_000);
    signal?.addEventListener('abort', stop, { once: true });
    entry.done.then(finish);
  });
}

export function reviews(ctx) {
  let observed, entry, restarted;
  // A price change on a different server size is irrelevant to this choice.
  const fingerprint = (item, { options, ...choice }) => key([item.owner, item.root, item.snapshot, item.region, choice]);
  function invalidate(inspecting = false) {
    if (!inspecting) restarted = null;
    if (inspecting && entry && !entry.result) {
      throw new Error('A review is already open. Wait for its decision. Do not start another review.');
    }
    observed = null;
    if (entry && (!inspecting || entry.result?.status !== 'approved')) {
      entry.controller.abort();
      entry = null;
    }
  }
  const observe = data => {
    observed = data;
    if (entry && (data.owner !== entry.owner || data.root !== entry.root || data.snapshot !== entry.snapshot)) {
      entry.controller.abort();
      entry = null;
    }
  };
  function current(root) {
    if (!observed || observed.root !== root || !observed.owner) throw invalid();
    const snapshot = creationSnapshot(root);
    if (observed.snapshot && snapshot !== observed.snapshot) throw invalid();
    return snapshot;
  }
  function requireApproval() {
    if (entry?.result?.status !== 'approved' || entry.controller.signal.aborted || !observed ||
        entry.owner !== observed.owner || entry.root !== observed.root || entry.expires <= Date.now()) throw missing();
    return entry;
  }
  async function request(args, { elicit, signal } = {}) {
    const root = toolProjectFolder(ctx, args.project_dir);
    if (signal?.aborted) return failed('interrupted');
    if (args.review_id !== undefined) {
      if (!entry || args.review_id !== entry.id || args.review !== undefined || args.apps_domain !== undefined ||
          root !== entry.root || entry.expires <= Date.now() || current(root) !== entry.snapshot) throw invalid();
      return waitFor(entry, signal);
    }
    if (args.apps_domain !== undefined && args.apps_domain !== observed?.report.apps_domain) throw invalid();
    const snapshot = current(root);
    const plan = prepare(ctx, observed, args.review);
    const scope = { owner: observed.owner, root, snapshot, region: observed.sizes?.region };
    const identity = fingerprint(scope, plan);
    if (entry?.identities.has(identity) && entry.expires > Date.now()) return waitFor(entry, signal);
    if (entry?.creating || (entry && !entry.result)) throw invalid();
    entry?.controller.abort();
    const controller = new AbortController();
    restarted = null;
    const item = entry = { id: randomUUID(), ...scope, identities: new Set([identity]), plan,
      controller, expires: Date.now() + 30 * 60_000 };
    const browser = Promise.withResolvers();
    item.done = ask(plan, ctx, elicit, controller.signal, browser.resolve).then(answer => {
      if (entry !== item || controller.signal.aborted) return failed('interrupted');
      try { if (current(root) !== snapshot) return failed('invalid_plan'); }
      catch { return failed('invalid_plan'); }
      const result = selected(plan, answer);
      // An in-window edit and the original request must converge on the same
      // decision. Only the final, explicitly chosen quote can be created.
      if (result.create_args) {
        const { size, disk_gb } = result.create_args;
        item.identities.add(fingerprint(item, { ...plan, ...price(plan.options, size, disk_gb) }));
      }
      return result;
    }).catch(() => failed('review_unavailable')).then(result => {
      if (controller.signal.aborted) result = failed('interrupted');
      item.result = result;
      return result;
    });
    // A native form stays bound to its parent call. A slower browser can
    // outlive that call, including when the client reports method-not-found.
    const stop = () => controller.abort();
    signal?.addEventListener('abort', stop, { once: true });
    try {
      const result = await Promise.race([item.done, browser.promise]);
      return result ?? await waitFor(item, signal);
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }
  async function create(args, action) {
    const item = requireApproval();
    const wanted = item.result.create_args;
    const quote = price(item.plan.options, args.size, args.disk_gb);
    if (!wanted || args.name !== wanted.name || args.subdomain !== wanted.subdomain || args.size !== wanted.size ||
        args.disk_gb !== wanted.disk_gb || args.domain !== (wanted.apps_domain ?? APPS_DOMAIN) ||
        item.owner !== args.owner || item.snapshot !== ctx.inspectedSnapshot ||
        !quote || quote.monthly !== args.monthly || quote.memory_gib !== args.memory_gib ||
        item.region !== args.region) throw missing();
    if (!item.creating) {
      item.creating = action().then(app => { item.appId = app.app_id; return app; },
        err => { item.creating = null; throw err; });
    }
    return item.creating;
  }
  function target(app, root) {
    const item = requireApproval();
    if (toolProjectFolder(ctx, item.root) !== item.root || (root && item.root !== root) ||
        app.app_id !== (item.appId ?? item.plan.app_id) || app.url !== item.plan.url ||
        app.visibility !== (item.plan.visibility === 'public' ? 'google_signup' : 'private') ||
        Boolean(app.signup_suspended) !== Boolean(item.plan.suspended)) throw missing();
    return item;
  }
  function settings() {
    const item = requireApproval();
    const safety = HOST.denyRules.notice(HOST.denyRules.file(ctx.paths))?.deny_rules?.in_the_plan;
    if (!item.plan.safety || (safety && safety !== item.plan.safety)) throw missing();
  }
  // A completed restart consumes the approval. Keep only what the next health
  // check needs to distinguish this deployment from an unrelated status check.
  function completed(item) {
    if (!item || entry !== item) return;
    invalidate();
    restarted = { id: item.appId ?? item.plan.app_id, url: item.plan.url, kind: item.plan.kind,
      until: Date.now() + 10 * 60_000 };
  }
  function healthy(app) {
    if (!restarted || restarted.id !== app.app_id || restarted.url !== app.url || Date.now() >= restarted.until) return null;
    const { kind } = restarted;
    restarted = null;
    return kind;
  }
  return { observe, invalidate, request, create, target, settings, completed, healthy,
    updating: owner => entry?.plan.kind === 'update' && entry.owner === owner && entry.result?.status === 'approved' };
}
