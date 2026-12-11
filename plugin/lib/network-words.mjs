// cli-plugin/plugin/lib/network-words.mjs
// The sentences for a request to Doorway that got no whole answer, and the one more sentence a package may add (api.mjs
// and loginProtocol.mjs both use them; this file imports nothing of theirs).

export const NO_CONNECTION = 'Doorway could not be reached. Check the internet connection, then call the tool again.';
export const noAnswer = ms => `Doorway did not answer within ${Math.max(1, Math.round(ms / 1000))} seconds. Call the tool again.`;

// What a package adds where it knows a reason (Cowork's virtual machine: host.connectionHint); '' elsewhere.
export const hintFor = (host, base) => { try { return host.connectionHint?.(new URL(base).host) || ''; } catch { return ''; } };
// A sentence with the hint after it, when there is one.
export const withHint = (sentence, host, base) => [sentence, hintFor(host, base)].filter(Boolean).join(' ');
