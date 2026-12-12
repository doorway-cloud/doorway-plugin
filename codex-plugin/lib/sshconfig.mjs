// cli-plugin/plugin/lib/sshconfig.mjs
// Doorway's own SSH settings: ssh_config and known_hosts in this build's folder
// (FILES_DIR: ~/.doorway for production), used as `ssh -F <folder>/ssh_config
// <alias>`, where the alias starts with the build's prefix (doorway- for
// production). The user's ~/.ssh/config and ~/.ssh/known_hosts are never read
// or written. hosts.json says which build wrote it, so one build never adopts
// another's files.
//
// Everything written here comes from the API, so every value is checked first:
// a newline or a stray keyword in a host name would otherwise let a bad
// response add, say, a ProxyCommand to the file ssh reads.

import fs from 'node:fs';
import path from 'node:path';
import { ENV, FILES_DIR, KNOWN_HOSTS_SHOWN as KNOWN_HOSTS_FILE, MOVED_FROM, SUBDOMAIN_RE, VM_SOURCE_DIR, VM_TRASH_DIR, VM_USER, alias, oldAlias } from './constants.mjs';
import { HOST } from './host/index.mjs';
import { PLATFORM } from './platform/index.mjs';
import { FILES_SHOWN, SSH_CONFIG_SHOWN, quotedPath, shownPath } from './shown.mjs';
import { parsePublicKey } from './sshkey.mjs';

const HOST_KEY_TYPES = new Set(['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa']);

export function validIPv4(host) {
  const parts = String(host).split('.');
  return parts.length === 4 && parts.every(p => /^(0|[1-9][0-9]{0,2})$/.test(p) && Number(p) <= 255);
}

// One app's entry from GET /v1/apps/{app_id} -> {subdomain, host, user, hostKeys}.
export function hostEntry(app) {
  if (!SUBDOMAIN_RE.test(String(app?.subdomain))) throw new Error('the app has an invalid subdomain');
  const ssh = app.ssh;
  if (!ssh || !ssh.host || !Array.isArray(ssh.host_keys) || ssh.host_keys.length === 0) return null;   // not known yet
  if (!validIPv4(ssh.host)) throw new Error('the VM address is not an IPv4 address');
  if (ssh.user !== VM_USER) throw new Error(`the VM login user is not ${VM_USER}`);
  const hostKeys = [...new Set(ssh.host_keys.map(line => {
    const { type, base64 } = parsePublicKey(line);              // also drops the comment
    if (!HOST_KEY_TYPES.has(type)) throw new Error(`unexpected host key type ${type.slice(0, 40)}`);
    return `${type} ${base64}`;
  }))];
  return { subdomain: app.subdomain, appId: String(app.app_id || ''), host: ssh.host, user: ssh.user, hostKeys };
}

// The names on one Host line: the alias, then the build's pre-0.9.0 name (oldAlias) unless it is another app's alias,
// since ssh would use the first block that matches.
function hostNames(e, entries) {
  const primary = new Set(entries.map(x => alias(x.subdomain)));
  const old = oldAlias(e.subdomain);
  return old && !primary.has(old) ? `${alias(e.subdomain)} ${old}` : alias(e.subdomain);
}

// The one function that writes a path into an ssh settings file (the engine's private settings and the files the AI's
// commands use). Windows (PLATFORM.sshPathQuoting): an absolute path has backslashes, often a space, and may have a %,
// which ssh reads as the start of a token in IdentityFile and UserKnownHostsFile; so it is written with forward
// slashes, in double quotes, with every % doubled. A path with a double quote or a line break can't be written that
// way and is refused with one sentence. A path under the home folder (~/...) is written as it is, and so is every
// path on the other systems, where the callers refuse a path with a space, a quote, a backslash or a % first
// (sync/ssh-settings.mjs): their output is what it has always been, byte for byte.
export function sshConfigPath(file, { quoting = PLATFORM.sshPathQuoting === true } = {}) {
  const text = String(file);
  if (!quoting || /^~[\\/]/.test(text)) return text;
  if (/["\r\n\0]/.test(text)) throw new Error('a path with a double quote or a line break in it can\'t be written in an ssh settings file');
  return `"${text.replace(/\\/g, '/').replace(/%/g, '%%')}"`;
}

// knownHostsFile and identityFile: today's file in this build's folder and today's key unless given (both as ~/ forms,
// which ssh expands on every system, Windows too). The engine's own copy (sync/ssh-settings.mjs) gives the full paths of
// its private known_hosts and of the key, so its ssh reads no file the AI can edit. quoting: only for tests.
export function renderSshConfig(entries, { knownHostsFile = KNOWN_HOSTS_FILE, identityFile = '~/.ssh/doorway_ed25519', quoting } = {}) {
  const knownHostsText = sshConfigPath(knownHostsFile, { quoting }), identityText = sshConfigPath(identityFile, { quoting });
  const out =['# Doorway SSH settings, written by the doorway CLI. Changes here are overwritten.',
    `# Use: ssh -F ${quotedPath(SSH_CONFIG_SHOWN)} ${alias('<subdomain>')}`, ''];
  for (const e of [...entries].sort((a, b) => a.subdomain.localeCompare(b.subdomain))) {
    out.push(`Host ${hostNames(e, entries)}`,
      `  HostName ${e.host}`,
      `  User ${e.user}`,
      '  Port 22',
      `  IdentityFile ${identityText}`,
      '  IdentitiesOnly yes',
      '  PreferredAuthentications publickey',
      '  PasswordAuthentication no',
      '  KbdInteractiveAuthentication no',
      '  StrictHostKeyChecking yes',
      `  UserKnownHostsFile ${knownHostsText}`,
      '  GlobalKnownHostsFile /dev/null',
      `  HostKeyAlias ${alias(e.subdomain)}`,
      '  CheckHostIP no',
      '  UpdateHostKeys no',
      '  BatchMode yes',
      '  ForwardAgent no',
      '  ForwardX11 no',
      '  ClearAllForwardings yes',
      '  ConnectTimeout 15',
      '  ServerAliveInterval 30',
      '  ServerAliveCountMax 4',
      '');
  }
  return out.join('\n');
}

// known_hosts lines are keyed by the HostKeyAlias, so a new public IP after a
// stop and start changes only HostName in ssh_config.
export function renderKnownHosts(entries) {
  const lines = [];
  for (const e of [...entries].sort((a, b) => a.subdomain.localeCompare(b.subdomain))) {
    for (const key of e.hostKeys) lines.push(`${alias(e.subdomain)} ${key}`);
  }
  return lines.join('\n') + (lines.length ? '\n' : '');
}

function writeAtomic(file, text, mode) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, { mode });
  fs.renameSync(tmp, file);
}

export function readHosts(p) {
  const f = readHostsFile(p.hosts);
  return f.kind === 'ok' ? f.hosts : [];
}

// One hosts.json as it is on disk: { kind: 'none' }, { kind: 'bad' } when it can't be read or isn't the JSON this
// code writes, or { kind: 'ok', environment (null for a file from before 0.9.0), hosts, text, mtimeMs }.
export function readHostsFile(file) {
  let text, mtimeMs;
  try { text = fs.readFileSync(file, 'utf8'); mtimeMs = fs.statSync(file).mtimeMs; } catch (e) { return e.code === 'ENOENT' ? { kind: 'none' } : { kind: 'bad' }; }
  let data;
  try { data = JSON.parse(text); } catch { return { kind: 'bad' }; }
  if (!data || typeof data !== 'object' || !Array.isArray(data.hosts)) return { kind: 'bad' };
  if (data.environment !== undefined && typeof data.environment !== 'string') return { kind: 'bad' };
  return { kind: 'ok', environment: data.environment ?? null, hosts: data.hosts.filter(e => SUBDOMAIN_RE.test(String(e?.subdomain))), raw: data.hosts, text, mtimeMs };
}

// Files in this build's folder that another build wrote, or that can't be read, stay as they are. A file without an
// "environment" was written before 0.9.0, by the only build there was, which now keeps its files elsewhere and
// moves them (migrate.mjs): so it is this build's only for the build that moves such files.
export function checkOwnFiles(p) {
  const f = readHostsFile(p.hosts);
  if (f.kind === 'none') return;
  if (f.kind === 'bad') {
    throw new Error(`${shownPath(`${FILES_DIR}/hosts.json`)} can't be read as Doorway's list of apps, so it is left as it is. ` +
      `Move it aside (or remove it) and call again: Doorway writes the list again from your apps.`);
  }
  if (f.environment === ENV || (f.environment === null && MOVED_FROM)) return;
  if (f.environment === null) {
    throw new Error(`${FILES_SHOWN} holds files from an older Doorway build for the team, so this plugin leaves them alone. ` +
      `Quit every ${HOST.name} session that uses that build, update it to 0.9.0 or later and start it once: it moves them. ` +
      `If no one uses that build on ${PLATFORM.here}, remove ${FILES_SHOWN} instead.`);
  }
  throw new Error(`${FILES_SHOWN} holds the files of the Doorway plugin's ${f.environment} build, so this one leaves them alone. ` +
    `Remove ${FILES_SHOWN} if that build isn't used on ${PLATFORM.here}.`);
}

// The three files for these entries, in folder `dir` (this build's folder, or one being built beside it).
export function writeHostFiles(dir, hosts) {
  writeAtomic(path.join(dir, 'hosts.json'), JSON.stringify({ environment: ENV, hosts }, null, 2) + '\n', 0o600);
  writeAtomic(path.join(dir, 'known_hosts'), renderKnownHosts(hosts), 0o600);
  writeAtomic(path.join(dir, 'ssh_config'), renderSshConfig(hosts), 0o600);
}

// Add or replace one app's entry, then rewrite both files from scratch.
export function saveHost(p, entry, files = PLATFORM.files) {
  checkOwnFiles(p);
  fs.mkdirSync(p.doorway, { recursive: true, mode: 0o700 });
  fs.chmodSync(p.doorway, 0o700);
  files?.keepPrivate(p.doorway, 'folder', FILES_SHOWN);      // Windows: only the owner's account (winacl.mjs)
  const hosts = readHosts(p).filter(e => e.subdomain !== entry.subdomain).map(hostEntryFromSaved).filter(Boolean);
  hosts.push(entry);
  writeHostFiles(p.doorway, hosts);
  return { alias: alias(entry.subdomain), sshConfig: p.sshConfig, knownHosts: p.knownHosts };
}

// Saved entries are re-checked before they are written again.
export function hostEntryFromSaved(e) {
  try {
    return hostEntry({ subdomain: e.subdomain, app_id: e.appId, ssh: { host: e.host, user: e.user, host_keys: e.hostKeys } });
  } catch { return null; }
}

export function sshCommand(subdomain) {
  return `ssh -F ${quotedPath(SSH_CONFIG_SHOWN)} ${alias(subdomain)}`;
}

// Left out of the sync. Excluded names are also kept from --delete, so what
// deploy.sh built on the VM stays there and never goes to the trash: without
// this, every redeploy of a Python app would move its whole .venv aside.
// .venv, __pycache__ and .next are never source, so they match anywhere;
// dist/ and build/ only as top-level folders, since a nested one can be source.
export const SYNC_EXCLUDES = ['.env*', '*.env', '.git', 'node_modules', '.venv', '__pycache__', '.next', '/dist/', '/build/'];

// A UTC timestamp, 20261112T101500Z, so two deploys on one day get two folders.
export function trashStamp(now = new Date()) {
  return now.toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '');
}

export function trashFolder(now = new Date()) {
  return `${VM_TRASH_DIR}/${trashStamp(now)}`;
}

// --backup --backup-dir: what the sync replaces or deletes on the VM is moved
// to a new trash folder, keeping its path, instead of being lost. The VM's
// rsync does the moving; Apple's rsync only has to pass the two options on.
// macOS up to 14 ships rsync 2.6.9, which has them. macOS 15.0 to 15.3 runs
// openrsync only for options it lists, and it doesn't list these, so 2.6.9
// runs. macOS 15.4 and later ship openrsync, which has and sends them.
// The folder is fixed when the command is made: use each command for one sync.
export function rsyncCommand(subdomain, now = new Date()) {
  const excludes = SYNC_EXCLUDES.map(p => `--exclude ${/[*?[]/.test(p) ? `'${p}'` : p}`).join(' ');
  return `rsync -rlt --delete --backup --backup-dir=${trashFolder(now)} ${excludes} -e "ssh -F $HOME/${FILES_DIR}/ssh_config" ./ ${alias(subdomain)}:${VM_SOURCE_DIR}/`;
}

