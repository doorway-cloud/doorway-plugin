// cli-plugin/plugin/hooks/rules/stores.mjs
// The sign-in stores whose rules apply to every command, on every platform, in this order. Each store has
// commandProblem (the whole command text) and segmentProblem (one simple command, wrappers stripped); each
// returns a reason or null.

import * as darwin from './store-darwin.mjs';
import * as linux from './store-linux.mjs';
import * as win32 from './store-win32.mjs';

export const STORES = Object.freeze([darwin, linux, win32]);

export function storeCommandProblem(command, stores = STORES) {
  for (const store of stores) {
    const problem = store.commandProblem(command);
    if (problem) return problem;
  }
  return null;
}

export function storeSegmentProblem(s, stores = STORES) {
  for (const store of stores) {
    const problem = store.segmentProblem(s);
    if (problem) return problem;
  }
  return null;
}
