#!/usr/bin/env node
// cli-plugin/plugin/hooks/guard-codex.mjs
// Codex PreToolUse hook: the Doorway guard for Codex (plugin/hooks/hooks.json of the Codex package starts it). It
// reads the hook input (JSON) on stdin and prints Codex's refusal (JSON, exit status 0) or nothing; for a call of one
// of this build's own tools it also leaves the mark the engine looks for (lib/guardmark.mjs).
// Codex lets the call through when a hook crashes, times out, exits with another status or prints text it can't read
// (codex-rs/hooks/src/events/pre_tool_use.rs), so nothing here may fail on its way out: the rules are loaded inside a
// try (a broken file refuses instead of crashing), every error is a refusal, and the only output is that JSON.
// It always reads stdin to its end, since Codex counts a hook that stops reading as failed, and keeps no more than
// MAX_INPUT of it.

const FALLBACK = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny',
  permissionDecisionReason: 'The Doorway guard could not check this call, so it is refused.' } });
const LIMIT = 8 * 1024 * 1024;      // adapters/codex.mjs MAX_INPUT, here too in case that file can't be loaded
// Codex stops the hook after its 10-second timeout and then lets the call through: answer well before that if the
// input never ends.
const STDIN_WAIT_MS = 5000;

// after: run once the answer is written and before the process ends (the first-look record); whatever it does, the
// process then ends with status 0.
let done = false;
function finish(text, after = null) {
  if (done) return;
  done = true;
  const exit = () => process.exit(0);
  const end = () => { if (!after) { exit(); return; } Promise.resolve().then(after).then(exit, exit); };
  if (!text) { end(); return; }
  try { process.stdout.write(text, end); } catch { exit(); }
}
process.on('uncaughtException', () => finish(FALLBACK));
process.on('unhandledRejection', () => finish(FALLBACK));

// The team's build only: the first-look record of this call's names (lib/firstlook.mjs), after the answer is written.
// It catches everything, so nothing it does can change the answer.
async function firstLook(text) {
  try {
    if (!text || !(await import('../lib/constants.mjs')).FIRST_LOOK) return;
    (await import('../lib/firstlook.mjs')).recordHook(JSON.parse(text));
  } catch { /* the record never changes the answer */ }
}

const timer = setTimeout(() => finish(FALLBACK), STDIN_WAIT_MS);
const chunks = [];
let size = 0, tooBig = false;
process.stdin.on('data', chunk => {
  if (tooBig) return;
  size += chunk.length;
  if (size > LIMIT) { tooBig = true; chunks.length = 0; return; }
  chunks.push(chunk);
});
process.stdin.on('error', () => finish(FALLBACK));
process.stdin.on('end', async () => {
  clearTimeout(timer);
  try {
    const { codexAnswer, denyOutput, prepareMark, TOO_BIG_REASON } = await import('./adapters/codex.mjs');
    const text = tooBig ? '' : Buffer.concat(chunks).toString('utf8');
    if (!tooBig) await prepareMark(text);       // Windows, for one of this build's own tools only: the checks of the marks folder
    finish(tooBig ? denyOutput(TOO_BIG_REASON) : codexAnswer(text), () => firstLook(text));
  } catch {
    finish(FALLBACK);
  }
});
