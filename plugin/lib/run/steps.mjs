// cli-plugin/plugin/lib/run/steps.mjs
// The fixed list of server steps doorway_run may run, and one run of a step over ssh with the engine's own fresh
// settings (design rules 11, 12 and 15). The command line that reaches the server is built here from fixed strings
// (constants.mjs, the same ones doorway_status and the deploy steps give). The only words that vary are the few
// arguments checked below, and none of their patterns allows a character a shell reads specially: no space, quote,
// ; $ ` \ * ? [ ~ & | < > ( ) { } #, no line break, no .. part. Nothing the AI writes is ever part of a command
// line in any other way. ssh gets an argument array and no local shell.
//
// What doorway_run reads back is the app's own output, and the AI wrote the app: `log` (and `deploy`) can show
// whatever the app or deploy.sh prints, including a key the app chose to print, and the engine cannot prevent that
// (design limit T2, 07-attack-findings.md). The engine only keeps the sign-in, the key and its own private folder
// out of every result.

import { Readable } from 'node:stream';
import { localCommand } from '../delivery.mjs';
import { VM_SOURCE_DIR, VM_TRASH_DIR, alias } from '../constants.mjs';
import { PLATFORM } from '../platform/index.mjs';
import { hidePaths, run, sshEnv } from '../sync/copy.mjs';
import { alwaysLeftOut } from '../sync/leave-outs.mjs';
import { privateSettings } from '../sync/ssh-settings.mjs';

// Where the server keeps one <line>.log per Procfile line (doorway_status's vm.logs; vm-image's doorway-layout).
export const VM_LOGS_DIR = '/srv/app/logs';

export const LOG_LINES = Object.freeze([40, 200]);
// Each pattern as text (for the tool's input schema) and as the expression the engine checks with.
export const PATTERNS = Object.freeze({
  process: '^[a-z][a-z0-9_-]{0,30}$',
  trash: `^${VM_TRASH_DIR}/[0-9]{8}T[0-9]{6}Z$`,                  // the form doorway_sync's trash.folder has
  file: '^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$',                  // design rule 12
});
export const PROCESS_RE = new RegExp(PATTERNS.process);
export const TRASH_RE = new RegExp(PATTERNS.trash);
export const FILE_RE = new RegExp(PATTERNS.file);
// Every varying word, once more, just before it goes into a command line: the characters all three patterns share.
const WORD_RE = /^[A-Za-z0-9._/-]+$/;

const MINUTE = 60 * 1000;
const SHOWN = 8000;              // characters of output in a result, at most (the last ones)
const KEPT = 64 * 1024;          // bytes of output kept while a step runs: always more than SHOWN characters

// Each step: the extra arguments it takes, its command line, the longest it may run, and the most output shown.
export const STEPS = Object.freeze({
  deploy: Object.freeze({ args: [], command: () => localCommand('deploy'), limitMs: 30 * MINUTE }),
  restart: Object.freeze({ args: [], command: () => localCommand('restart'), limitMs: 10 * MINUTE }),
  health: Object.freeze({ args: [], command: () => localCommand('health'), limitMs: MINUTE / 2, shown: 2000 }),
  log: Object.freeze({ args: ['lines', 'process'], command: a => `tail -n ${a.lines} ${VM_LOGS_DIR}/${a.process}.log`, limitMs: MINUTE / 2 }),
  set_aside: Object.freeze({ args: ['trash'], command: a => `ls -A ${a.trash}`, limitMs: MINUTE / 2 }),
  make_readable: Object.freeze({ args: ['file'], command: a => `chmod g+r -- ${VM_SOURCE_DIR}/${a.file}`, limitMs: MINUTE / 2 }),
});
export const STEP_NAMES = Object.freeze(Object.keys(STEPS));
export const STEP_ARGS = Object.freeze(['lines', 'process', 'trash', 'file']);

export const RULES = Object.freeze({
  step: `step must be one of ${STEP_NAMES.join(', ')}`,
  lines: 'lines must be 40 or 200',
  process: 'process must be the name of a Procfile line: a lowercase letter, then at most 30 lowercase letters, digits, _ or -',
  trash: `trash must be the trash.folder that doorway_sync returned, in the form ${VM_TRASH_DIR}/20261120T100500Z`,
  file: `file must be one plain path below ${VM_SOURCE_DIR}, of letters, digits, dot, dash and underscore with / between folders, not starting with a dash, no part . or .., at most 200 characters, and not a secret file's name`,
});
const refuse = rule => new Error(`Nothing was run: ${rule}.`);

// The checked step: { step, command, limitMs, shown }. Throws before anything starts when a word is not allowed.
// args: the call's step and step arguments as the AI sent them.
export function stepFor(args = {}, { command = true } = {}) {
  const name = args.step;
  if (typeof name !== 'string' || !Object.hasOwn(STEPS, name)) throw refuse(RULES.step);
  const step = STEPS[name];
  const given = STEP_ARGS.filter(k => args[k] !== undefined);
  const wrong = given.filter(k => !step.args.includes(k));
  if (wrong.length) throw refuse(`the step ${name} takes ${step.args.length ? `only ${step.args.join(' and ')}` : 'no other argument'}, not ${wrong.join(' or ')}`);
  const words = {};
  if (name === 'log') {
    const lines = args.lines ?? LOG_LINES[0];
    if (!LOG_LINES.includes(lines)) throw refuse(RULES.lines);
    const proc = args.process ?? 'web';
    if (typeof proc !== 'string' || !PROCESS_RE.test(proc)) throw refuse(RULES.process);
    Object.assign(words, { lines: String(lines), process: proc });
  }
  if (name === 'set_aside') {
    if (typeof args.trash !== 'string' || !TRASH_RE.test(args.trash)) throw refuse(RULES.trash);
    words.trash = args.trash;
  }
  if (name === 'make_readable') {
    const f = args.file;
    if (typeof f !== 'string' || f.length > 200 || !FILE_RE.test(f) || f.startsWith('-')) throw refuse(RULES.file);
    if (f.split('/').some(part => part === '.' || part === '..' || alwaysLeftOut(part))) throw refuse(RULES.file);
    words.file = f;
  }
  // Once more, whatever the checks above let through: a word with any other character never reaches a command.
  for (const [k, w] of Object.entries(words)) if (!WORD_RE.test(w) || w.startsWith('-')) throw refuse(RULES[k]);
  return { step: name, ...(command ? { command: step.command(words) } : {}), limitMs: step.limitMs, shown: step.shown || SHOWN };
}

// The ssh arguments for one step: the private config, the alias, and the one fixed command line.
export const sshArgs = (config, subdomain, command) => ['-F', config, alias(subdomain), command];

// What a step printed, fit for a result: the private folder's path and the home folder shortened; terminal colour
// codes, other control characters and the invisible direction marks removed (line breaks and tabs stay); the last
// `limit` characters, and whether it was cut.
export function cleanOutput(text, { dir, home, limit = SHOWN } = {}) {
  let t = hidePaths(text || '', { dir, home });
  t = t.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '').replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '');
  const cut = t.length > limit;
  return { text: cut ? t.slice(-limit) : t, cut };
}

// The output of a running step, in the order it came from either stream: its last KEPT bytes. When it was cut, the
// partial first line (and any partial path in it) is always beyond the last SHOWN characters, so never shown.
export function outputBuffer() {
  let chunks = [], size = 0;
  return {
    push(d) {
      chunks.push(Buffer.from(d)); size += d.length;
      if (size > 2 * KEPT) { const all = Buffer.concat(chunks).subarray(-KEPT); chunks = [all]; size = all.length; }
    },
    text: () => Buffer.concat(chunks).subarray(-KEPT).toString('utf8'),
  };
}

// The words of a result about the output: { output, output_cut? }.
export function shownOutput(raw, { dir, home, limit }) {
  const { text, cut } = cleanOutput(raw, { dir, home, limit });
  return { output: text, ...(cut ? { output_cut: `The output was longer: only its last ${limit.toLocaleString('en-US')} characters are shown.` } : {}) };
}

export const STOPPED = 'The step\'s connection was stopped, because the engine closed. What it did on the server is not known.';

// Runs one checked step. entry: the app's checked host entry; p: paths(); programs: the trusted { ssh }; out: an
// outputBuffer(); children: a Set the caller can stop at close, and then stopped() answers true; onDir gets the private
// folder as soon as it exists.
// Never throws: a failure is { ok: false, ... }. It says only what is known: the exit status and the output.
export async function runStep({ step, entry, p, programs, ticket, onProof, out = outputBuffer(), children = new Set(), onDir = () => {}, limitMs = step.limitMs, stopped = () => false }) {
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 1000);
  let settings = null;
  const shown = () => shownOutput(out.text(), { dir: settings?.dir, home: p.home, limit: step.shown });
  try {
    try { settings = privateSettings(p, entry); } catch (e) { throw new Error(String(e?.message || e).replace(/^Nothing was copied:/, 'Nothing was run:')); }
    onDir(settings.dir);
    const env = sshEnv(p.home);
    // A managed job is data on stdin. The only executable is fixed here. Never
    // include the proof stream in results, even partial progress or errors.
    const command = ticket ? 'sudo -n /usr/local/sbin/doorway-deploy' : step.command;
    const r = await run(programs.ssh, sshArgs(settings.config, entry.subdomain, command), {
      cwd: p.home, env, limitMs, children, input: ticket ? Readable.from([ticket + '\n']) : null,
      onData: (d, stream) => { if (!ticket || stream === 'stderr') out.push(d); },
    });
    if (ticket && r.code === 0 && !r.timedOut && !stopped()) onProof(r.out);
    // Where ssh says the key is readable by other accounts (the system layer has a sentence for it), that sentence is the
    // whole answer: never ssh's own text, which names paths.
    const unprotected = PLATFORM.files?.unprotectedKeyLine;
    if (unprotected && r.code !== 0 && /UNPROTECTED PRIVATE KEY FILE/.test(`${out.text()}${r.err}`)) return { ok: false, seconds: seconds(), exit_status: r.code, error: unprotected };
    const base = { seconds: seconds(), exit_status: r.code, ...shown() };
    const secs = Math.max(1, Math.round(limitMs / 1000));
    const span = secs >= 60 ? `${Math.round(secs / 60)} minutes` : `${secs} second${secs === 1 ? '' : 's'}`;
    if (r.timedOut) return { ok: false, ...base, error: `The step ran longer than ${span}, so Doorway closed its connection to the server. What it did there is not known.` };
    // The engine closed while the step ran. The real ssh answers that signal with exit status 255, not with the
    // signal, so the caller says it (stopped), and the note about 255 below is not given for it.
    if (stopped() && r.code !== 0) return { ok: false, ...base, error: STOPPED };
    if (r.code === null) return { ok: false, ...base, error: r.signal ? `The step's connection was stopped (${r.signal}). What it did on the server is not known.` : `ssh could not be started: ${cleanOutput(r.err, { dir: settings.dir, home: p.home, limit: 300 }).text}` };
    if (r.code === 0) return { ok: true, ...base };
    return { ok: false, ...base, ...(r.code === 255 ? { note: 'Exit status 255 is usually ssh\'s own: it could not reach the server or sign in to it.' } : {}) };
  } catch (e) {
    return { ok: false, seconds: seconds(), error: cleanOutput(e?.message || e, { dir: settings?.dir, home: p.home, limit: 500 }).text };
  } finally {
    settings?.remove();
  }
}
