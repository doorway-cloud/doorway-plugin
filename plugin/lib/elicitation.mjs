// Standard MCP form requests nested inside a tools/call. Keep these distinct from both
// the client's calls and roots/list. A late response must never answer a later question.
import { randomUUID } from 'node:crypto';
import { within } from './host/limit.mjs';

const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const failure = reason => ({ action: 'failed', reason });

function answer(msg) {
  if (msg.jsonrpc !== '2.0') return failure('invalid_reply');
  // Only "method not found" means the client didn't display the question. A decline,
  // an invalid reply or another error never gives us permission to ask a second way.
  if ('error' in msg) {
    return !('result' in msg) && msg.error?.code === -32601 && typeof msg.error.message === 'string'
      ? { action: 'unsupported' } : failure('form_unavailable');
  }
  const { action, content } = msg.result ?? {};
  if (action === 'decline' || action === 'cancel') return { action };
  // The tool validates the decision against the exact choices it offered.
  return action === 'accept' && object(content) ? { action, content } : failure('invalid_reply');
}

export function formRequests(send) {
  const pending = new Map();
  let supported = false, explicitMode = false;

  function elicit({ message, requestedSchema }, signal) {
    const ms = within(45000);   // Leave the tool time to return before the host's deadline.
    if (signal.aborted || !ms) return Promise.resolve(failure(signal.aborted ? 'interrupted' : 'timed_out'));
    const id = 'plan-' + randomUUID();
    const params = { message, requestedSchema };
    if (explicitMode) params.mode = 'form';
    return new Promise(resolve => {
      const finish = result => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        resolve(result);
      };
      const stop = () => {
        finish(failure(signal.aborted ? 'interrupted' : 'timed_out'));
        send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } });
      };
      const timer = setTimeout(stop, ms);
      pending.set(id, finish);
      signal.addEventListener('abort', stop, { once: true });
      send({ jsonrpc: '2.0', id, method: 'elicitation/create', params });
    });
  }

  return {
    initialize(version, capability) {
      explicitMode = version === '2025-11-25';
      // An empty capability is the original, form-only declaration. URL-only hosts
      // cannot be asked to show a form, even if they advertise elicitation.
      supported = (explicitMode || version === '2025-06-18') && object(capability) &&
        (!Object.keys(capability).length || object(capability.form));
    },
    forCall(signal) {
      // The session may revoke a plan (for example on sign-out) while the
      // parent call is still open. Withdraw the native question in either case.
      const ask = (request, reviewSignal) => elicit(request, reviewSignal
        ? AbortSignal.any([signal, reviewSignal]) : signal);
      return { signal, elicit: supported ? ask : null };
    },
    took(msg) {
      if (msg?.method !== undefined) return false;
      const finish = pending.get(msg?.id);
      if (!finish) return false;
      finish(answer(msg));
      return true;
    },
  };
}
