// A receipt can answer "what happened to job X?" after the host reloads.
// It grants no permission to run a step. Never persist paths, output, arguments,
// source, keys or tokens. The token authenticates the receipt, and the current
// workspace, host and server must match before a result is shown.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { API_BASE, HOST_ID } from '../constants.mjs';
import { toolProjectFolder } from '../project.mjs';
import { hostEntry } from '../sshconfig.mjs';
import { KEPT_MS, JOB_RE } from './jobs.mjs';

const MUTATIONS = new Set(['copy', 'deploy', 'restart']);
const filename = /^job-[0-9a-f]{16}\.json$/;
const owned = s => s.uid === process.getuid() && (s.mode & 0o077) === 0;

function folder(ctx) {
  const parent = ctx.paths?.doorway;
  if (!parent || !process.getuid || !fs.existsSync(parent)) return null;
  const base = fs.lstatSync(parent);
  if (!base.isDirectory() || base.uid !== process.getuid() || (base.mode & 0o022)) return null;
  const dir = path.join(parent, 'jobs');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || !owned(stat)) return null;
  const cutoff = Date.now() - KEPT_MS;
  for (const name of fs.readdirSync(dir)) {
    if (!filename.test(name)) continue;
    const file = path.join(dir, name);
    try {
      const info = fs.lstatSync(file);
      if (info.isFile() && info.mtimeMs < cutoff) fs.unlinkSync(file);
    } catch { /* a concurrent reader may have removed it */ }
  }
  return dir;
}

function signer(ctx, credential, app, source) {
  const project = toolProjectFolder(ctx, source || ctx.inspectedProject);
  const { dev, ino } = fs.statSync(project);
  const server = hostEntry(app);
  if (!server || !credential) throw new Error('Missing deployment context.');
  const scope = [HOST_ID, ctx.apiBase || API_BASE, project, dev, ino, server,
    app.url, app.visibility, app.size, app.disk_gb, app.disk_gb_target];
  return record => crypto.createHmac('sha256', credential)
    .update(JSON.stringify(['doorway-job-v1', scope, record])).digest('hex');
}

export function trackJob(ctx, job, credential, app, step, source) {
  if (!MUTATIONS.has(step)) return;
  try {
    const dir = folder(ctx);
    if (!dir) return;
    const sign = signer(ctx, credential, app, source);
    const file = path.join(dir, 'job-' + job.id + '.json');
    const write = state => {
      const record = { id: job.id, target: app.app_id, step, state, at: Date.now() };
      const temp = path.join(dir, 'job-' + crypto.randomBytes(8).toString('hex') + '.json');
      fs.writeFileSync(temp, JSON.stringify({ record, mac: sign(record) }), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, file);
    };
    write('unknown');
    job.promise.then(result => write(result.ok === true ? 'succeeded' : 'failed')).catch(() => {});
  } catch { /* Unsupported or unsafe storage means an unknown result, never a replay. */ }
}

export async function recoverJob(ctx, id, copy) {
  if (typeof id !== 'string' || !JOB_RE.test(id)) return null;
  try {
    const dir = folder(ctx);
    if (!dir) return null;
    const fd = fs.openSync(path.join(dir, 'job-' + id + '.json'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let record, mac;
    try {
      const stat = fs.fstatSync(fd);
      if (!owned(stat) || !stat.isFile() || stat.nlink !== 1 || stat.size > 512) return null;
      ({ record, mac } = JSON.parse(fs.readFileSync(fd, 'utf8')));
    } finally { fs.closeSync(fd); }
    const age = Date.now() - record.at;
    if (record.id !== id || !Number.isSafeInteger(record.at) || age < 0 || age >= KEPT_MS ||
        !MUTATIONS.has(record.step) || (record.step === 'copy') !== copy ||
        typeof record.target !== 'string' || !/^app_[a-zA-Z0-9_-]{1,80}$/.test(record.target)) return null;
    // Only read the owner's current target. A healthy VM may still be running the previous release.
    const credential = await ctx.getCredential();
    const app = await ctx.api.app(record.target);
    if (app.app_id !== record.target || signer(ctx, credential, app)(record) !== mac) return null;
    return { recovered: true, started: false, job: id, step: record.step, app: app.subdomain, app_id: app.app_id,
      status: app.status, last_local_result: record.state, release_verified: false,
      next: 'No action was repeated. Check the intended app and release before continuing. If uncertain, report the last known step and stop. Server health alone cannot verify this release. Never repeat an upload or activation without renewed approval.' };
  } catch { return null; }
}
