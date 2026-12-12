// cli-plugin/plugin/lib/cli.mjs
// The doorway command: login, logout, whoami, laptops, apps, ssh-config, recovery cancel, setup, mcp, and in the team's
// build first-look.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { ApiError, client, findApp } from './api.mjs';
import { API_BASE, CLI, ENV, FIRST_LOOK, TERMINAL_COMMAND, VERSION, dashboardFor, paths } from './constants.mjs';
import { systemProblem } from './checks.mjs';
import { daysLeft, keyState, thisLaptop, todayUtc, warning } from './laptops.mjs';
import * as login from './loginProtocol.mjs';
import { recordLines } from './firstlook.mjs';
import { serve } from './mcp.mjs';
import { settleFiles } from './migrate.mjs';
import { HOST } from './host/index.mjs';
import { PLATFORM } from './platform/index.mjs';
import { recoveryLine } from './recovery.mjs';
import { refreshLink, setup } from './setup.mjs';
import { signInProblems } from './signin-problem.mjs';
import { KNOWN_HOSTS_SHOWN, SSH_CONFIG_SHOWN } from './shown.mjs';
import { cleanLabel, deviceName, ensureKey, fingerprint } from './sshkey.mjs';
import { hostEntry, saveHost, sshCommand } from './sshconfig.mjs';
import { doorwayTools } from './tools.mjs';

// One line per command, the descriptions lined up after the longest, with this build's command name.
const COMMANDS = [
  ['login [--name "Device name"] [--no-browser]', 'Sign this laptop in and approve its SSH key with your passkey'],
  ['logout', "Remove this laptop's sign-in from the keychain"],
  ['whoami', "Show who is signed in and this laptop's key"],
  ['laptops', 'List your approved laptops and when each approval ends'],
  ['apps', 'List your apps'],
  ['ssh-config <subdomain>', `Write ${SSH_CONFIG_SHOWN} and ${KNOWN_HOSTS_SHOWN} for one app`],
  ['recovery cancel', "Cancel a recovery of your account with a new passkey that you didn't ask for"],
  ['setup [--yes]', `Put this plugin's ${CLI} on your terminal's PATH (asks first)`],
  [HOST.words.mcpUse || 'mcp', HOST.words.mcpWhat || `Run the ${HOST.name} plugin's MCP server on stdio`],
  ...(FIRST_LOOK ? [['first-look', 'Show what the AI tool told this plugin (names and kinds only), to paste for the Doorway team']] : []),
];
const HELP = [`${CLI}${ENV === 'production' ? '' : ` (${ENV})`}`, '',
  ...COMMANDS.map(([use, what]) => `  ${`${CLI} ${use}`.padEnd(Math.max(...COMMANDS.map(([u]) => CLI.length + 1 + u.length)))}  ${what}`), ''].join('\n');

export const openUrl = url => PLATFORM.openUrl(url);
// The sign-in code on the clipboard, where the system layer has a copy (copyText: macOS only); elsewhere nothing (tools/login.mjs).
export const copyToClipboard = PLATFORM.copyText ? text => PLATFORM.copyText(text) : null;

// true when `ssh doorway-<sub> true` logs in, 'refused' when the key is refused, 'unprotected' when ssh will not use a key
// that other accounts can read (only where the system layer has a sentence for it: Windows). timeoutMs: doorway_status gives what
// is left of a call that has a limit (host/limit.mjs); never 0, which execFile reads as "no limit".
export const sshCheck = (host, config, timeoutMs = 30000) => new Promise(resolve =>
  execFile(PLATFORM.programs.ssh, ['-F', config, host, 'true'], { timeout: Math.max(1, timeoutMs), windowsHide: true }, (e, _out, err) =>
    resolve(!e ? true : PLATFORM.files?.unprotectedKeyLine && /UNPROTECTED PRIVATE KEY FILE/.test(String(err)) ? 'unprotected'
      : /Permission denied/.test(String(err)) ? 'refused' : false)));

export function realDeps() {
  // A system the beta doesn't support has no secret store yet; every command and tool stops at systemProblem there.
  // The sentence the sign-in store tells when it can't use the sign-in on disk is shown to the owner (signin-problem.mjs).
  const signInProblem = signInProblems();
  return { keychain: PLATFORM.supported ? PLATFORM.secretStore({ onProblem: signInProblem.add }) : null, paths: paths(), apiBase: API_BASE, projectDir: HOST.projectDir(),
    openUrl, copyToClipboard, sshCheck, ensureKey, deviceName, today: todayUtc, systemProblem, migrate: () => settleFiles(paths()), refreshLink, signInProblem };
}

const today = deps => (deps.today || todayUtc)();

// The fingerprint of ~/.ssh/doorway_ed25519.pub, or null before the first login.
function localFingerprint(deps) {
  try { return fingerprint(fs.readFileSync(deps.paths.pub, 'utf8')); } catch { return null; }
}

// Labels come from the backend; keep terminal control characters out of the output.
const printable = v => String(v ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, '?');

// The notice lines for a /v1/me answer: this laptop's approval ending, then a recovery of the account.
function notices(me, deps) {
  return [warning(thisLaptop(me, localFingerprint(deps)), today(deps)), recoveryLine(me)].filter(Boolean);
}

// The same lines from a /v1/me lookup of its own. Never throws: a failed lookup must not
// break the command it is added to.
async function lookupNotices(c, deps) {
  try { return notices(await c.me(), deps); } catch { return []; }
}

function option(args, name) {
  const i = args.indexOf(name);
  return i < 0 ? undefined : (args[i + 1] ?? '');
}

async function signedInClient(deps) {
  const saved = await deps.keychain.load();
  if (!saved?.credential) throw new ApiError(401, 'signed_out', `Not signed in. Run ${CLI} login.`);
  return client({ base: deps.apiBase, getCredential: async () => saved.credential });
}

async function cmdLogin(args, out, deps) {
  const name = option(args, '--name');
  const label = name ? cleanLabel(name) : await deps.deviceName();
  const key = await deps.ensureKey(deps.paths, label);
  out(`Device:      ${label}`);
  out(`SSH key:     ${deps.paths.key}${key.created ? ' (new)' : ''}`);
  out(`Fingerprint: ${key.fingerprint}`);
  const { verifier, challenge } = login.pkce();
  const state = login.newState();
  const listener = await login.listen(state);
  try {
    const { loginId, approveUrl, confirmCode } = await login.start({ base: deps.apiBase, deviceName: label, publicKey: key.publicKey, fingerprint: key.fingerprint, challenge, redirectUri: listener.redirectUri, state });
    if (confirmCode) out(`Code:        ${confirmCode}`);
    out('');
    out(confirmCode ? 'Check that the page shows the same device name and fingerprint, type the code, then approve. If you are new to Doorway, the page first asks you to continue with Google and make a passkey. The page asks for your passkey only if this laptop is new or its approval is running out.'
      : 'Check that the page shows the same device name and fingerprint, then approve. If you are new to Doorway, the page first asks you to continue with Google and make a passkey. The page asks for your passkey only if this laptop is new or its approval is running out.');
    if (args.includes('--no-browser')) out(`Open: ${approveUrl}`);
    else { out(`Opening ${approveUrl}`); await deps.openUrl(approveUrl).catch(() => out(`Could not open a browser. Open: ${approveUrl}`)); }
    out('Waiting for approval (up to 10 minutes)...');
    const { code } = await listener.result;
    const { saved, vmsFailed } = await login.exchange({ base: deps.apiBase, loginId, code, verifier });
    await deps.keychain.save(saved);
    const me = await client({ base: deps.apiBase, getCredential: async () => saved.credential }).me();
    const laptop = (me.laptops || []).find(l => l.fingerprint === key.fingerprint);
    out(`Signed in as ${me.email}.${laptop ? ` This laptop's key is approved until ${laptop.expires}.` : ''}`);
    const recovery = recoveryLine(me);
    if (recovery) out(recovery);
    if (vmsFailed.length) out(`Some of your VMs didn't get the new access list yet. Run ${CLI} login again in a few minutes; it copies the list again.`);
  } finally {
    listener.close();
  }
}

async function cmdLogout(out, deps) {
  const saved = await deps.keychain.load();
  if (saved?.credential) await login.logout({ base: deps.apiBase, credential: saved.credential });
  await deps.keychain.remove();
  out('Signed out on this laptop. Its SSH key stays approved until it expires or you remove the laptop in the dashboard.');
}

async function cmdWhoami(out, deps) {
  const me = await (await signedInClient(deps)).me();
  const fp = localFingerprint(deps);
  out(`${me.email} (${me.user_id})`);
  out(`Passkey: ${me.has_passkey ? 'yes' : 'no'}`);
  for (const l of me.laptops || []) out(`Laptop: ${l.label}  ${l.fingerprint}  until ${l.expires}${l.fingerprint === fp ? '  (this laptop)' : ''}`);
  for (const line of notices(me, deps)) out(line);
}

async function cmdLaptops(out, deps) {
  const me = await (await signedInClient(deps)).me();
  const fp = localFingerprint(deps);
  const day = today(deps);
  const rows = (me.laptops || []).map(l => {
    const state = keyState(l.expires, day);
    const n = state && state !== 'expired' ? daysLeft(l.expires, day) : 0;
    return [printable(l.label), printable(l.fingerprint), `until ${printable(l.expires)}`,
      state === 'expired' ? 'expired' : state ? `${n} day${n === 1 ? '' : 's'} left` : '', fp && l.fingerprint === fp ? '(this laptop)' : ''];
  });
  if (!rows.length) out(`No laptops approved yet. Run ${CLI} login on a laptop to approve it.`);
  const widths = [0, 1, 2, 3].map(i => Math.max(...rows.map(r => r[i].length)));
  for (const r of rows) out(r.map((v, i) => (i < 4 ? v.padEnd(widths[i]) : v)).join('  ').trimEnd());
  out(`Remove a laptop in the dashboard: ${dashboardFor()}`);
  const recovery = recoveryLine(me);
  if (recovery) out(recovery);
}

async function cmdApps(out, deps) {
  const c = await signedInClient(deps);
  const noticed = lookupNotices(c, deps);
  const { apps = [] } = await c.apps();
  if (!apps.length) out('No apps yet.');
  for (const a of apps) out(`${a.subdomain.padEnd(32)} ${String(a.status).padEnd(9)} ${String(a.size).padEnd(7)} ${a.url}`);
  for (const line of await noticed) out(line);
}

async function cmdSshConfig(subdomain, out, deps) {
  if (!subdomain) throw new Error(`usage: ${CLI} ssh-config <subdomain>`);
  const c = await signedInClient(deps);
  const noticed = lookupNotices(c, deps);
  const listed = await findApp(c, { subdomain });
  const app = await c.app(listed.app_id);
  const entry = app.status === 'ready' ? hostEntry(app) : null;
  let code = 1;
  if (!entry) out(`${subdomain} is not ready yet (status: ${app.status}).`);
  else {
    const settled = settleFiles(deps.paths);    // an older session may have written the old folder again
    if (settled) out(settled);
    const saved = saveHost(deps.paths, entry);
    out(`Wrote ${saved.sshConfig} and ${saved.knownHosts}.`);
    out(`Connect with: ${sshCommand(subdomain)}`);
    code = 0;
  }
  for (const line of await noticed) out(line);
  return code;
}

// DELETE /v1/recovery with this laptop's sign-in: an approved laptop may cancel a recovery
// (step 4, part 4f), so the owner can stop one they didn't ask for without their passkey.
async function cmdRecovery(args, out, deps) {
  if (args[0] !== 'cancel' || args.length > 1) { out(`usage: ${CLI} recovery cancel`); return 2; }
  const signIn = `This laptop isn't signed in to Doorway, or its approval has ended. Run ${CLI} login, then ${CLI} recovery cancel again. ` +
    `Or cancel it with your old passkey on the dashboard: ${dashboardFor()}`;
  try {
    await (await signedInClient(deps)).cancelRecovery();
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) { out('There\'s no recovery to cancel.'); return 0; }
    // The backend's own words where they say more than "sign in": a laptop removed from the list, or a
    // recovery that already ran.
    if (e instanceof ApiError && e.said && ((e.status === 403 && e.code === 'laptop_not_approved') || (e.status === 409 && e.code === 'too_late'))) {
      out(e.code === 'too_late' ? e.said : `${e.said.replace(/[.!?]?$/, '.')} Cancel it with your old passkey on the dashboard: ${dashboardFor()}`);
      return 1;
    }
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) { out(signIn); return 1; }
    throw e;
  }
  out('The recovery is cancelled. Nothing changed: your passkey and laptops work as before.');
  out('If you didn\'t ask for it, someone may be signed in to your Google account. Change your Google password.');
  return 0;
}

export async function main(argv, out = s => process.stdout.write(s + '\n'), deps = null) {
  const [cmd, ...args] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { out(HELP); return 0; }
  if (cmd === '--version') { out(VERSION); return 0; }
  const d = deps || realDeps();
  if (cmd !== 'mcp') d.signInProblem?.showWith(out);       // on the owner's own screen, never on the MCP channel
  // Reads only the record's folder (firstlook.mjs): before any check of this computer, and before any file moves.
  if (cmd === 'first-look' && FIRST_LOOK) { for (const line of recordLines({ paths: d.paths })) out(line); return 0; }
  // The plugin's MCP server starts whatever the computer: its tools then say what is missing, in one line.
  const problem = cmd === 'mcp' ? null : (d.systemProblem || systemProblem)();
  if (problem) { out(problem); return 1; }
  if (cmd === 'setup') return setup(args, out);
  let moved = null;
  try { moved = d.migrate ? d.migrate() : null; } catch (e) { moved = `Couldn't move this plugin's files to their new folder (${e?.message || e}); the old ones are where they were.`; }
  if (moved && cmd !== 'mcp') out(moved);
  switch (cmd) {
    case 'login': await cmdLogin(args, out, d); return 0;
    case 'logout': await cmdLogout(out, d); return 0;
    case 'whoami': await cmdWhoami(out, d); return 0;
    case 'laptops': await cmdLaptops(out, d); return 0;
    case 'apps': await cmdApps(out, d); return 0;
    case 'ssh-config': return cmdSshConfig(args[0], out, d);
    case 'recovery': return cmdRecovery(args, out, d);
    case 'mcp': {
      // Where the owner chooses the project folders (HOST.folders: the desktop extension), the only words after mcp are
      // --folders and the folders (host/desktop.mjs reads them from the command line). Elsewhere every word after mcp
      // is ignored, as it always was. The usage line goes to stderr: this command's stdout carries only the protocol,
      // and the app that started it shows stderr in its log.
      if (HOST.folders && args.length && args[0] !== '--folders') { process.stderr.write(`usage: ${CLI} ${HOST.words.mcpUse}\n`); return 2; }
      const log = m => process.stderr.write(`${CLI} mcp: ${m}\n`);
      try { const line = d.refreshLink?.(); if (line) log(line); } catch { /* the terminal's link is a convenience */ }
      if (moved) log(moved);
      // Where the AI tool named no folder and may name one through MCP roots (HOST.roots), the server builds the tools
      // once it knows (mcp.mjs).
      const viaRoots = Boolean(HOST.roots) && !d.projectDir;
      await serve({ input: process.stdin, output: process.stdout, tools: viaRoots ? null : doorwayTools({ ...d, moved }),
        toolsFor: viaRoots ? projectDir => doorwayTools({ ...d, moved, projectDir }) : null, log, record: !deps });
      return 0;
    }
    default: out(HELP); return 2;
  }
}
