// cli-plugin/plugin/lib/tools/index.mjs
// The plugin's MCP tools, a file each: TOOLS (what tools/list returns) and doorwayTools(deps), which builds them
// with the state they share in one MCP server process: the cached sign-in credential, the API client, the price
// table, the first run's check of this computer and the files-moved lines told once. Each returns a plain object
// that the MCP server sends back as JSON text. No result ever contains the sign-in credential or a key value.

import { client } from '../api.mjs';
import { systemProblem } from '../checks.mjs';
import { paths as pathsFor } from '../constants.mjs';
import { markGate } from '../guardmark.mjs';
import { HOST } from '../host/index.mjs';
import { limitCall } from '../host/limit.mjs';
import { todayUtc } from '../laptops.mjs';
import { TOOL_NAMES } from '../tool-names.mjs';
import { CREATE, createTool } from './create.mjs';
import { INSPECT, inspectTool } from './inspect.mjs';
import { KEYS, keysTool } from './keys.mjs';
import { LOGIN, loginTool } from './login.mjs';
import { STATUS, statusTool } from './status.mjs';
import { SYNC, syncTool } from './sync.mjs';
import { RUN, runTool } from './run.mjs';
import { reviews } from './review.mjs';

export { costOf } from './shared.mjs';
export { loginFailed } from './login.mjs';

// Named from tool-names.mjs, which the guard hook reads too; checked below, so the two can't drift.
export const TOOLS = [LOGIN, INSPECT, CREATE, STATUS, KEYS, SYNC, RUN];
if (TOOLS.length !== TOOL_NAMES.length || TOOLS.some((t, k) => t.name !== TOOL_NAMES[k])) {
  throw new Error('the tool list and tool-names.mjs differ');
}

export function doorwayTools(deps) {
  const { keychain, paths, apiBase, projectDir, openUrl, sshCheck, ensureKey, deviceName, programs, sleep = ms => new Promise(r => setTimeout(r, ms)), today = todayUtc, now = () => new Date() } = deps;
  let credential = null;          // cached for this process; never returned
  const getCredential = async () => {
    if (!credential) credential = (await keychain.load())?.credential || null;
    return credential;
  };
  const api = client({ base: apiBase, getCredential, fetchImpl: deps.fetchImpl || fetch });
  let table = null;               // GET /v1/sizes, once it answered
  const prices = async ({ refresh = false } = {}) => {
    if (refresh || !table) table = await api.sizes().catch(() => null);
    return table;
  };
  // The first run's check of this computer (checks.mjs), once per process, and the one-time move of this build's
  // files (migrate.mjs), told once, on the first tool result.
  let problem;
  // Lines about this build's files (the start's move, or a merge before a write), each told once.
  const told = new Set();
  let pendingMove = [];
  const tellMove = line => { if (line && !told.has(line)) { told.add(line); pendingMove.push(line); } };
  tellMove(deps.moved);
  const systemCheck = () => {
    if (problem === undefined) problem = (deps.systemProblem || systemProblem)();
    if (problem) throw new Error(problem);
  };
  // In a package whose AI tool may skip the guard without a word (HOST.guardMark: Codex), every call needs the guard's
  // mark first (guardmark.mjs), after the check of this computer. The one place that asks for it, so no tool can forget.
  const gate = !HOST.guardMark ? (name, fn) => fn : (name, fn) => {
    const needsProjectDir = Boolean(TOOLS.find(t => t.name === name)?.inputSchema?.required?.includes('project_dir'));
    const marked = markGate(name, fn, { host: HOST, needsProjectDir, now: () => now().getTime(), paths: () => (paths?.home ? paths : pathsFor()) });
    return async (...args) => { systemCheck(); return marked(...args); };
  };
  const checked = fn => async (args, progress, request) => {
    systemCheck();
    // Only the MCP transport supplies a request context. No tool argument can disable review.
    if (HOST.planReview && request && !ctx.review) ctx.review = reviews(ctx);
    const result = await fn(args, progress, request);
    // What the sign-in store could not unlock (signin-problem.mjs: Windows), told once, with the step to take.
    const problems = deps.signInProblem?.take() ?? [];
    // On doorway_login's own waiting_for_approval its next already says what to do (end the turn), so no tool call here.
    const problemNext = result?.status === 'waiting_for_approval'
      ? 'Put this line word for word at the top of your reply to the owner.'
      : 'Tell the owner this in one line, then call doorway_login to sign in again.';
    const withProblem = problems.length && result && typeof result === 'object'
      ? { ...result, sign_in_problem: { tell_the_owner: problems.join(' '), next: problemNext } } : result;
    if (!pendingMove.length || !withProblem || typeof withProblem !== 'object') return withProblem;
    const note = pendingMove.join(' ');
    pendingMove = [];
    return { ...withProblem, files_moved: { tell_the_owner: note } };
  };

  // What the tool files share: the deps they use, and this process's state through functions, so a change one tool
  // makes (a new or dropped credential, the price table) is what the next call of any tool sees.
  // programs: only tests give it, in place of the system's trusted ssh and rsync (doorway_sync).
  const ctx = { keychain, paths, apiBase, projectDir, openUrl, sshCheck, ensureKey, deviceName, programs, sleep, today, now,
    api, getCredential, setCredential: c => { credential = c; }, prices, table: () => table, tellMove,
    copyToClipboard: deps.copyToClipboard || null };      // the sign-in code's copy (tools/login.mjs); tests give their own or none
  const login = loginTool(ctx);
  const sync = syncTool(ctx);
  // host: only tests give it, in place of HOST, for doorway_status's deploy_with, doorway_sync's approved,
  // doorway_inspect's project_app and doorway_login's signed_in next. A copy and a server step never run for the same app at once: each tool asks the other.
  ctx.host = deps.host;
  const run = runTool(ctx);
  ctx.resetBuild = run.resetBuild;
  ctx.copyRunning = appId => sync.copyRunning(appId);
  ctx.stepRunning = appId => run.stepRunning(appId);

  const tools = {
    doorway_login: checked(login.doorway_login), doorway_inspect: checked(inspectTool(ctx)), doorway_create_app: checked(createTool(ctx)),
    doorway_status: checked(statusTool(ctx)), doorway_keys: checked(keysTool(ctx)), doorway_sync: checked(sync.doorway_sync),
    doorway_run: checked(run.doorway_run),
    secret: () => credential,
    close: () => { ctx.review?.invalidate(); login.close(); sync.close(); run.close(); },
  };
  // In a package whose AI tool stops a call after a fixed time (HOST.callSeconds: Codex), every call ends within it
  // (host/limit.mjs). callLimitMs: only tests give it, for a small limit. The Claude Code package never comes here.
  const limitMs = deps.callLimitMs ?? (HOST.callSeconds ? HOST.callSeconds * 1000 : null);
  const said = name => {
    if (name === 'doorway_sync' || name === 'doorway_run') {
      return `${name} stopped waiting. Check the original job ID. If the result is unknown, stop. Do not repeat the operation.`;
    }
    if (name === 'doorway_create_app') {
      return 'The server request timed out. Check the original app in the dashboard. Do not change the target or upload files. Only retry the same approved plan.';
    }
    return HOST.words.outOfTime?.(name) || `${name} didn't finish in time. Call ${name} again with the same arguments.`;
  };
  const limit = !limitMs ? (name, fn) => fn : (name, fn) => limitCall(limitMs, fn, { name, said });
  for (const name of TOOL_NAMES) tools[name] = limit(name, gate(name, tools[name]));
  return tools;
}
