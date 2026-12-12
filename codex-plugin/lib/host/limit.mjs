// cli-plugin/plugin/lib/host/limit.mjs
// The longest one tool call may take, for an AI tool that stops a call after a fixed time (HOST.callSeconds: Codex
// stops one after 60 seconds, learn.chatgpt.com/docs/extend/mcp, tool_timeout_sec). tools/index.mjs wraps every tool
// in limitCall there, and the engine's waits and requests ask how much of the call is left: a request to Doorway gets
// at most what is left (within), a wait ends in time for the answer (endBy, timeLeft), and a call that still runs at
// the end answers one sentence instead of being cut off by the AI tool without a word. What a call started (a sign-in
// page, a copy, a server step, a create the backend resumes) goes on, and the next call picks it up.
// Outside such a call (an AI tool with no limit, the terminal command, work that goes on after a call ended) nothing
// is shortened: timeLeft() is Infinity, within(ms) is ms and endBy(t) is t.

import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

// What is kept back at the end of a call, so its own answer gets out before the limit.
export const MARGIN_MS = 1000;

// Milliseconds left for work in the call running now (its deadline less the margin), or Infinity.
export function timeLeft(now = Date.now()) {
  const s = store.getStore();
  return s ? s.deadline - MARGIN_MS - now : Infinity;
}

// A time limit of ms for one step, shortened to what is left of the call; 0 when nothing is left.
export const within = ms => Math.max(0, Math.min(ms, timeLeft()));

// A wait's deadline (a time in ms), moved forward to the end of the call's own time when that comes first.
export const endBy = deadline => Math.min(deadline, Date.now() + timeLeft());

// Runs fn outside any call: for work that goes on after the call that started it has answered (the sign-in's
// exchange once the browser comes back), so that call's deadline never cuts it short.
export const outsideCall = fn => store.exit(fn);

// The error a step throws when the call has no time left for it (the name a timed-out fetch has, so callers that
// treat a timeout already treat this one).
export function outOfTime() {
  const e = new Error('This call had no time left to ask Doorway. Call the tool again.');
  e.name = 'TimeoutError';
  return e;
}

// fn (a tool) as a call that ends within ms: its waits and requests are shortened as above, and if it still runs at
// the end, or fails on a timeout with no time left, the call fails with said(name) (one sentence for the AI). The
// tool's own work is not stopped; its late result or error is dropped.
export function limitCall(ms, fn, { name, said }) {
  return (...args) => {
    const deadline = Date.now() + ms;
    return store.run({ deadline }, () => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(said(name))), Math.max(0, deadline - Date.now()));
      Promise.resolve().then(() => fn(...args)).then(result => { clearTimeout(timer); resolve(result); }, error => {
        clearTimeout(timer);
        const late = (error?.name === 'TimeoutError' || error?.name === 'AbortError') && timeLeft() < 100;
        reject(late ? new Error(said(name)) : error);
      });
    }));
  };
}
