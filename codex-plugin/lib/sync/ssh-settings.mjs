// cli-plugin/plugin/lib/sync/ssh-settings.mjs
// The engine's own ssh settings for one copy (design rule 11, attack/safety.md finding 16). The ssh_config and
// known_hosts in this build's files folder are for the AI's own commands, and the AI can edit them, so the engine
// never hands them to its own ssh or rsync. For each run it writes a fresh private folder (mode 0700, a random
// name, under this build's files folder) with an ssh config and a known_hosts rendered from the host entry it just
// checked, and removes it when the run ends. On Windows the folder is private by access list (platform/, winacl.mjs).

import fs from 'node:fs';
import path from 'node:path';
import { PLATFORM } from '../platform/index.mjs';
import { FILES_SHOWN } from '../shown.mjs';
import { renderKnownHosts, renderSshConfig } from '../sshconfig.mjs';

export const PRIVATE_PREFIX = 'sync-';
const STALE_MS = 60 * 60 * 1000;     // longer than any copy may run (copy.mjs), so an older folder is a leftover

// rsync splits its -e value on white space and reads quotes in it, and ssh reads % and quotes in a config's paths:
// a path with any of them is refused rather than quoted by guesswork. Where ssh is started directly with an argument
// array (no rsync) and the system writes such paths into a config safely (PLATFORM.sshPathQuoting: Windows, where every
// path has backslashes and many have a space), only the rsync way keeps this refusal: the path given with -F is one
// argument, and the paths inside the config are written by sshConfigPath. Every other system keeps the refusal for all.
const UNSAFE = /[\s'"\\%]/;

// { dir, config, knownHosts, remove() } for one run. p: paths(); entry: hostEntry() of the app, just checked.
// options: files (the layer's private-file questions), rsync (this run's ssh is started by rsync: true only for the
// rsync copy), quoting (does the system quote paths; tests may give it).
export function privateSettings(p, entry, { files = PLATFORM.files, rsync = false, quoting = PLATFORM.sshPathQuoting === true } = {}) {
  if ((rsync || !quoting) && (UNSAFE.test(p.doorway) || UNSAFE.test(p.key))) {
    throw new Error(`Nothing was copied: Doorway can't run its own copy here, because the path of ${FILES_SHOWN} or of the SSH key has a space, a quote, a backslash or a % in it.`);
  }
  fs.mkdirSync(p.doorway, { recursive: true, mode: 0o700 });
  files?.keepPrivate(p.doorway, 'folder', FILES_SHOWN);      // Windows: only the owner's account (winacl.mjs)
  const dir = fs.mkdtempSync(path.join(p.doorway, PRIVATE_PREFIX));
  const remove = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* removed by the next sweep */ } };
  try {
    fs.chmodSync(dir, 0o700);
    files?.keepPrivate(dir, 'folder', dir);                  // this copy's own folder, before anything is written in it
    const knownHosts = path.join(dir, 'known_hosts'), config = path.join(dir, 'ssh_config');
    let text;
    try { text = renderSshConfig([entry], { knownHostsFile: knownHosts, identityFile: p.key, quoting }); } catch (e) { throw new Error(`Nothing was copied: ${e.message}.`); }
    fs.writeFileSync(knownHosts, renderKnownHosts([entry]), { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(config, text, { mode: 0o600, flag: 'wx' });
    return { dir, config, knownHosts, remove };
  } catch (e) { remove(); throw e; }
}

// Private folders an engine that ended without cleaning up left behind (it was stopped, or crashed): only real
// folders with this prefix, older than an hour. Never throws.
export function sweepPrivate(p, now = Date.now()) {
  let names = [];
  try { names = fs.readdirSync(p.doorway); } catch { return; }
  for (const name of names) {
    if (!name.startsWith(PRIVATE_PREFIX)) continue;
    const dir = path.join(p.doorway, name);
    try {
      const st = fs.lstatSync(dir);
      if (st.isDirectory() && now - st.mtimeMs > STALE_MS) fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* try again next time */ }
  }
}
