// cli-plugin/plugin/lib/sync/copy.mjs
// One run of the engine's own copy with the system's trusted rsync: today's options exactly as rsyncCommand builds
// them (-rlt --delete --backup --backup-dir=<a new trash folder>), the leave-outs of leave-outs.mjs, and ssh with
// the run's private settings. Then one fixed command over the same ssh lists what the copy set aside. Every
// program gets an argument array and no shell. The private folder is removed on every way out.

import { spawn } from 'node:child_process';
import { TRASH_KEPT, VM_SOURCE_DIR, alias } from '../constants.mjs';
import { PLATFORM } from '../platform/index.mjs';
import { trashFolder } from '../sshconfig.mjs';
import { excludeArgs } from './leave-outs.mjs';
import { privateSettings } from './ssh-settings.mjs';

export const COPY_LIMIT_MS = 30 * 60 * 1000;     // a copy still running after this is stopped
const LIST_LIMIT_MS = 30 * 1000;
const SHOWN = 50;                                // names of what was set aside, at most
const SAID = 2000;                               // characters of rsync's own error output, at most

// The arguments of the copy, in order. config: the run's private ssh config; now: fixes the trash folder.
export function rsyncArgs({ ssh, config, subdomain, now, bring, leaveOut, found }) {
  return ['-rlt', '--delete', '--backup', `--backup-dir=${trashFolder(now)}`,
    ...excludeArgs({ bring, leaveOut, found }),
    '-e', `${ssh} -F ${config}`, './', `${alias(subdomain)}:${VM_SOURCE_DIR}/`];
}

// The one command that lists the run's trash folder: its files and links, as paths below it, at most SHOWN + 1
// (one more says there are more). Exit 3 when the folder isn't there (rsync makes none when it moves nothing).
export function listCommand(folder) {
  if (!/^\/srv\/app\/trash\/\d{8}T\d{6}Z$/.test(folder)) throw new Error('not a trash folder');
  return `test -d ${folder} || exit 3; cd ${folder} && find . \\( -type f -o -type l \\) -print | head -n ${SHOWN + 1}`;
}

// The environment of the engine's own ssh and rsync: the layer's (every system but Windows: PATH /usr/bin:/bin, HOME, LANG
// and LC_ALL set to C, as it has always been; Windows: its own folders by their fixed names and the home folder).
export const sshEnv = home => (typeof PLATFORM.sshEnv === 'function' ? PLATFORM.sshEnv(home) : { PATH: '/usr/bin:/bin', HOME: home, LANG: 'C', LC_ALL: 'C' });

// A child process, waited for: { code, signal, out, err (its last 16 KB), timedOut }. env is the small fixed one.
// input: a readable stream for its standard input (the pack, transport-pack.mjs); without it, none.
// onData, when given, gets every piece of output as it comes, from either stream (doorway_run keeps them in order).
export function run(program, args, { cwd, env, limitMs, children, input = null, onData }) {
  return new Promise(resolve => {
    let out = '', err = '', timedOut = false, child;
    try { child = spawn(program, args, { cwd, env, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], shell: false, windowsHide: true }); }
    catch (e) { resolve({ code: null, signal: null, out: '', err: String(e?.message || e), timedOut }); return; }
    children.add(child);
    if (input) {
      // The far end may stop reading early (the server's script refused the pack): that is its answer, not a crash.
      child.stdin.on('error', () => {});
      input.on('error', e => { err = (err + String(e?.message || e)).slice(-16384); child.stdin.destroy(); });
      input.pipe(child.stdin);
    }
    const keep = (s, d) => (s + d).slice(-16384);
    child.stdout.on('data', d => { out = keep(out, d); onData?.(d, 'stdout'); });
    child.stderr.on('data', d => { err = keep(err, d); onData?.(d, 'stderr'); });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 5000).unref(); }, limitMs);
    timer.unref();
    child.on('error', e => { err = keep(err, String(e?.message || e)); });
    child.on('close', (code, signal) => { clearTimeout(timer); children.delete(child); resolve({ code, signal, out, err, timedOut }); });
  });
}

// The private folder's path and the home folder shortened in a program's text. Windows' ssh may print a path with
// forward slashes (the settings file is written with them), so both forms of each are shortened; elsewhere the two
// forms are the same text and nothing changes.
export function hidePaths(text, { dir, home }) {
  let t = String(text);
  const both = p => [...new Set([p, p.replace(/\\/g, '/')])];
  if (dir) for (const d of both(dir)) t = t.split(d).join('<the private ssh settings>');
  if (home) for (const h of both(home)) t = t.split(h).join('~');
  return t;
}

// Text a program printed, fit for a result: no control characters but newlines, the private folder's path and the
// home folder shortened, the last SAID characters from a line's start. Where ssh says the key is readable by other
// accounts (the system layer has a sentence for it: Windows), that sentence stands in, never ssh's own text.
export function shorten(text, { dir, home }) {
  let t = String(text || '');
  const line = PLATFORM.files?.unprotectedKeyLine;
  if (line && /UNPROTECTED PRIVATE KEY FILE/.test(t)) return line;
  t = hidePaths(t, { dir, home });
  t = t.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '?').trim();
  if (t.length > SAID) { t = t.slice(-SAID); const nl = t.indexOf('\n'); if (nl >= 0 && nl < t.length - 1) t = t.slice(nl + 1); }
  return t;
}

// A name from the server for a result: printable, at most 200 characters.
const shownName = s => s.replace(/^\.\//, '').replace(/[\x00-\x1f\x7f-\x9f]/g, '?').slice(0, 200);

// What a copy set aside, for its result: the one fixed listing command over ssh with the run's private settings.
// Used by both ways of copying (and transport-pack.mjs).
export async function listTrash({ programs, settings, entry, folder, root, env, children }) {
  const listed = await run(programs.ssh, ['-F', settings.config, alias(entry.subdomain), listCommand(folder)], { cwd: root, env, limitMs: LIST_LIMIT_MS, children });
  let setAside;
  if (listed.code === 3) setAside = 'nothing';
  else if (listed.code === 0) {
    const names = listed.out.split('\n').filter(Boolean).map(shownName);
    setAside = names.length ? names.slice(0, SHOWN) : 'nothing';
    if (names.length > SHOWN) setAside.push(`and more (only the first ${SHOWN} are shown)`);
  } else setAside = null;
  return { folder, set_aside: setAside, kept: TRASH_KEPT,
    ...(setAside === null ? { note: 'Doorway could not list what this copy set aside.' } : {}) };
}

// Runs one copy. root: the project's real path; entry: the app's checked host entry; p: paths(); programs: the
// trusted { ssh, rsync }; found: the walk's paths. children: a Set the caller can stop at close; onDir gets the
// private folder as soon as it exists (so close can remove it). Never throws: a failure is { ok: false, ... }.
export async function runCopy({ root, entry, p, programs, now = new Date(), bring = [], leaveOut = [], found = [], children = new Set(), onDir = () => {}, limitMs = COPY_LIMIT_MS }) {
  const started = Date.now();
  const folder = trashFolder(now);
  const seconds = () => Math.round((Date.now() - started) / 1000);
  let settings = null;
  try {
    if (/[\s'"\\]/.test(programs.ssh)) throw new Error('Nothing was copied: the path of ssh has a space or a quote in it.');
    settings = privateSettings(p, entry, { rsync: true });
    onDir(settings.dir);
    const env = sshEnv(p.home);
    const copied = await run(programs.rsync, rsyncArgs({ ssh: programs.ssh, config: settings.config, subdomain: entry.subdomain, now, bring, leaveOut, found }),
      { cwd: root, env, limitMs, children });
    // rsync's 24: some files vanished while it ran, which a project being edited can do; the rest arrived.
    const ok = copied.code === 0 || copied.code === 24;
    const trash = await listTrash({ programs, settings, entry, folder, root, env, children });
    if (ok) return { ok: true, seconds: seconds(), trash, ...(copied.code === 24 ? { note: 'Some files changed or vanished while they were copied; the rest arrived. Copy again to be sure.' } : {}) };
    const why = copied.timedOut ? `The copy took longer than ${Math.round(limitMs / 60000)} minutes and was stopped.`
      : copied.code === null && !copied.signal ? 'rsync could not be started.'
        : copied.signal ? `rsync was stopped (${copied.signal}).` : `rsync stopped with exit code ${copied.code}.`;
    return { ok: false, seconds: seconds(), error: why, rsync_said: shorten(copied.err, { dir: settings.dir, home: p.home }), trash };
  } catch (e) {
    return { ok: false, seconds: seconds(), error: shorten(e?.message || e, { dir: settings?.dir, home: p.home }) };
  } finally {
    settings?.remove();
  }
}
