// GET /v1/me is the source for new-app eligibility. These checks never take
// access away from an existing app. The API enforces the rules again at create.
import { BRAND, DASHBOARD_URL } from '../constants.mjs';

// Never let a late account or price response restore a stale approval.
export function clearInspection(ctx, { inspecting = false } = {}) {
  ctx.review?.invalidate(inspecting);
  ctx.inspectedOwner = ctx.inspectedDomain = ctx.inspectedProject = ctx.inspectedSnapshot = ctx.quotedPrices = null;
  ctx.inspection = Symbol();
  return ctx.inspection;
}

const NEW_ONLY = 'Do not propose a new app, edit its files or create a server. Existing apps can still be managed.';

export function blocked(reason, tell_the_owner, retry = 'Check again with doorway_login and doorway_inspect when the owner is ready.') {
  return { allowed: false, reason, tell_the_owner, next: NEW_ONLY + ' ' + retry };
}

export function creationEligibility(me) {
  const waitlisted = typeof me?.waitlisted === 'boolean' ? me.waitlisted : null;
  const deny = (reason, words) => ({ waitlisted, creation: blocked(reason, words) });
  if (waitlisted) return deny('waitlisted', `This account is on the beta waitlist. ${BRAND} will email you when you can create apps.`);
  if (me?.has_passkey === false) return deny('passkey_required', `Add a passkey on your dashboard before creating an app. ${DASHBOARD_URL}#passkeys`);
  if (['pending', 'held'].includes(me?.recovery?.state) || me?.recovered?.apps_moving === true) {
    return deny('recovery_pending', 'New apps are paused during account recovery.');
  }
  if (me?.backup_ready === false) return deny('backup_passkey_needed', `Add a backup passkey on your dashboard before creating an app. ${DASHBOARD_URL}#passkeys`);
  if (waitlisted === null || me.has_passkey !== true || me.backup_ready !== true || me.recovery != null
      || typeof me.user_id !== 'string' || !me.user_id.trim() || typeof me.email !== 'string' || !me.email.trim()) {
    return deny('unknown', `${BRAND} couldn’t check whether you can create an app. Try again.`);
  }
  return { waitlisted, creation: { allowed: true, reason: 'eligible' } };
}
