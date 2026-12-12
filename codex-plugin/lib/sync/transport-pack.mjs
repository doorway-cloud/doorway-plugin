// cli-plugin/plugin/lib/sync/transport-pack.mjs
// One run of the engine's copy for a system without a trusted rsync (piece S1b): the pack (pack.mjs) is written to
// the run's private folder, then sent on ssh's standard input to the fixed script (server-script.mjs), which checks
// it and lets the server's own rsync copy it into place. ssh gets the run's own fresh settings (ssh-settings.mjs,
// design rule 11) and an argument array, no local shell; the remote command line holds only the fixed text, as
// base64, and the eight arguments the engine made and checked. Then the same listing as the rsync way says what the
// copy set aside. The result has the same fields as runCopy's.
//
// The pack goes as it is (form 'binary') or as base64 text in lines of 76 (form 'base64'), for an ssh that may not
// pass bytes through unharmed; the system layer picks the form (platform/, copy.send).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { alias } from '../constants.mjs';
import { PLATFORM } from '../platform/index.mjs';
import { trashFolder, trashStamp } from '../sshconfig.mjs';
import { COPY_LIMIT_MS, listTrash, run, shorten, sshEnv } from './copy.mjs';
import { leaveOutLists, packProject } from './pack.mjs';
import { BUSY_EXIT, FORMS, remoteCommand, scriptAnswer, serverArgs } from './server-script.mjs';
import { privateSettings } from './ssh-settings.mjs';
import { walkProject } from './walk.mjs';

// Bytes in, base64 text out, 57 bytes (76 characters) to a line.
export function base64Lines() {
  let rest = Buffer.alloc(0);
  return new Transform({
    transform(chunk, _enc, done) {
      const all = Buffer.concat([rest, chunk]);
      const whole = all.length - (all.length % 57);
      rest = all.subarray(whole);
      let text = '';
      for (let i = 0; i < whole; i += 57) text += `${all.subarray(i, i + 57).toString('base64')}\n`;
      done(null, text);
    },
    flush(done) { done(null, rest.length ? `${rest.toString('base64')}\n` : ''); },
  });
}

// Runs one copy with the pack. As runCopy (copy.mjs), plus: entries, the walk's entries for the first try (the
// walk runs again before a later one); form, 'binary' or 'base64'; executable, 'bit' or 'shebang' (pack.mjs); quoting,
// whether the system writes paths into an ssh settings file by quoting them (Windows: its ssh.exe has backslashes and
// often a space in its path, and is started here with an argument array, so only a system that does not quote refuses
// such a path; the system layer says, tests may give it).
// Never throws: a failure is { ok: false, ... }.
export async function runPack({ root, entry, p, programs, now = new Date(), bring = [], leaveOut = [], found = [], entries = null,
  children = new Set(), onDir = () => {}, limitMs = COPY_LIMIT_MS, form = 'binary', executable = 'bit', quoting = PLATFORM.sshPathQuoting === true }) {
  const started = Date.now();
  const folder = trashFolder(now);
  const stamp = trashStamp(now);
  const seconds = () => Math.round((Date.now() - started) / 1000);
  let settings = null;
  try {
    if (!FORMS.includes(form)) throw new Error('Nothing was copied: this system names no known way to send the pack.');
    if (!programs?.ssh || (!quoting && /[\s'"\\]/.test(programs.ssh))) throw new Error('Nothing was copied: the path of ssh is missing or has a space or a quote in it.');
    settings = privateSettings(p, entry, { quoting });
    onDir(settings.dir);
    const lists = leaveOutLists({ leaveOut, found });
    const out = path.join(settings.dir, 'pack.tgz');
    const walk = i => (i === 0 && entries ? entries : walkProject(root, { bring, leaveOut, collect: true }).entries);
    const packed = await packProject({ root, walk, lists, out, executable });
    const args = serverArgs({ runId: crypto.randomBytes(16).toString('hex'), sha256: packed.sha256, packBytes: packed.packBytes,
      entries: packed.entries, bytes: packed.bytes, stamp, bring, form });
    const env = sshEnv(p.home);
    const file = fs.createReadStream(out);
    const input = form === 'base64' ? file.pipe(base64Lines()) : file;
    const sent = await run(programs.ssh, ['-T', '-F', settings.config, alias(entry.subdomain), remoteCommand(args)],
      { cwd: root, env, limitMs, children, input });
    const answer = scriptAnswer(sent.out, { stamp, entries: packed.entries });
    const trash = await listTrash({ programs, settings, entry, folder, root, env, children });
    const vanished = packed.vanished ? { note: 'Some files vanished while they were packed; the rest arrived. Copy again to be sure.' } : {};
    if (sent.code === 0 && answer.done) return { ok: true, seconds: seconds(), trash, ...vanished };
    const why = sent.timedOut ? `The copy took longer than ${Math.round(limitMs / 60000)} minutes and was stopped.`
      : sent.code === null && !sent.signal ? 'ssh could not be started.'
        : sent.signal ? `ssh was stopped (${sent.signal}).`
          : sent.code === BUSY_EXIT ? 'Another copy to this app is running (from another session or computer), so nothing was changed: wait for it to end, then copy again.'
            : answer.said ? `The server stopped the copy: ${answer.said}` : `ssh stopped with exit code ${sent.code}.`;
    return { ok: false, seconds: seconds(), error: why, rsync_said: shorten(sent.err, { dir: settings.dir, home: p.home }), trash };
  } catch (e) {
    return { ok: false, seconds: seconds(), error: shorten(e?.message || e, { dir: settings?.dir, home: p.home }) };
  } finally {
    settings?.remove();
  }
}
