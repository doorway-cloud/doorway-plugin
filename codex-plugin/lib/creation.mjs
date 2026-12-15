// Keep only an opaque operation ID and a digest of the confirmed plan while a reply
// is outstanding. A receipt is never authorization to start a deployment.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BRAND, API_BASE, HOST_ID, appUrl, DISK_SIZES } from './constants.mjs';
import { ApiError } from './api.mjs';
import { toolProjectFolder } from './project.mjs';
import { walkProject } from './sync/walk.mjs';

const hash = data => crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
const idPattern = /^dc1-([0-9]{10})-[a-f0-9]{32}$/;
export class CreationError extends Error {}
const conflict = () => new CreationError('The creation result does not match this plan. Check the original app and confirm a new plan before continuing.');
const unsafe = () => new CreationError(`${BRAND} could not verify its private creation record. Check your apps on the dashboard before continuing.`);

// Reuse the upload exclusions and traversal limits. No source files are opened.
// Include folder identity so a replacement directory with the same path cannot resume.
export function creationSnapshot(root, files = null) {
  try {
    if (!path.isAbsolute(root) || fs.realpathSync.native(root) !== root) throw conflict();
    const stat = fs.lstatSync(root);
    if (!stat.isDirectory()) throw conflict();
    const { entries } = walkProject(root, { collect: true });
    const digest = crypto.createHash('sha256').update(JSON.stringify([root, stat.dev, stat.ino]));
    for (const { path: rel, type, st, link } of entries) {
      const facts = JSON.stringify([rel, type, st.dev, st.ino, st.mode, link,
        ...(type === 'dir' ? [] : [st.size, st.mtimeMs, st.ctimeMs])]);
      digest.update(facts);
      if (files && type !== 'dir') files.set(rel, facts);
    }
    return digest.digest('hex');
  } catch {
    throw new CreationError(`${BRAND} could not verify the project folder. Inspect it again before creating an app.`);
  }
}

function checkPrivate(stat) {
  if (stat.uid !== process.getuid() || (stat.mode & 0o077)) throw unsafe();
}

// Only use a real, private directory owned by this user. No local account data,
// paths, app names, credentials, project contents or approvals are written.
function records(dir) {
  const root = path.join(dir, 'creations');
  fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  const parent = fs.lstatSync(dir);
  if (!parent.isDirectory() || parent.uid !== process.getuid() || (parent.mode & 0o022)) throw unsafe();
  fs.mkdirSync(root, { mode: 0o700, recursive: true });
  const stat = fs.lstatSync(root);
  checkPrivate(stat);
  if (!stat.isDirectory()) throw unsafe();
  return root;
}

function read(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    checkPrivate(info);
    if (!info.isFile() || info.size > 256 || info.nlink !== 1) throw unsafe();
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } finally { fs.closeSync(fd); }
}

export function creationRecords(ctx) {
  // Platforms without Unix file permissions keep the pending ID in this process only.
  const pending = new Map();
  return (owner, plan, quote) => {
    const destination = hash([ctx.apiBase || API_BASE, plan.subdomain]);
    const project = ctx.inspectedProject;
    const source = ctx.inspectedSnapshot;
    const inspection = ctx.inspection;
    const recheck = () => {
      // The current Codex call can have a different workspace from the last
      // inspection in the same process. Check its boundary before walking files.
      let current;
      try { current = toolProjectFolder(ctx, project); } catch { current = null; }
      if (!source || !current || current !== project || ctx.inspection !== inspection || ctx.inspectedOwner !== owner ||
          ctx.inspectedProject !== project || ctx.inspectedSnapshot !== source || creationSnapshot(current) !== source) {
        throw new CreationError('The project does not match the inspection. Inspect it again and confirm a new plan.');
      }
    };
    recheck();
    const scope = hash([HOST_ID, source, owner, 'create', 'private', plan, quote]);
    const now = Math.floor(Date.now() / 1000);
    const fresh = { key: `dc1-${now}-${crypto.randomBytes(16).toString('hex')}`, scope };
    let file, entry;
    try {
      if (ctx.paths?.doorway && process.getuid) {
        file = path.join(records(ctx.paths.doorway), destination + '.json');
        try {
          fs.writeFileSync(file, JSON.stringify(fresh), { flag: 'wx', mode: 0o600, flush: true });
          entry = fresh;
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          entry = read(file);
        }
      } else {
        entry = pending.get(destination) || fresh;
        pending.set(destination, entry);
      }
    } catch { throw unsafe(); }
    const clear = () => {
      if (!file) {
        if (pending.get(destination) === entry) pending.delete(destination);
        return;
      }
      try { if (read(file).key === entry.key) fs.unlinkSync(file); } catch { /* a stale receipt can only trigger another check */ }
    };
    const issued = idPattern.exec(entry?.key);
    if (!issued || Number(issued[1]) > now + 300) throw unsafe();
    if (now - Number(issued[1]) >= 86400) {
      clear();
      throw new CreationError('The pending creation expired. Check the dashboard and confirm the destination again.');
    }
    if (entry.scope !== scope) throw conflict();
    return { key: entry.key, owner, previous: entry !== fresh, clear, recheck };
  };
}

// A match on a name, address or size alone cannot recover an existing app.
export function matchesCreation(app, plan, key) {
  return app?.create_request_id === key && /^app_[0-9a-f]{20}$/.test(app.app_id)
    && app.subdomain === plan.subdomain && app.url === appUrl(plan.subdomain, plan.apps_domain)
    && app.name === plan.name && app.visibility === 'private' && app.size === plan.size
    && DISK_SIZES.includes(app.disk_gb) && (app.disk_gb_target ?? app.disk_gb) === plan.disk_gb
    && app.disk_gb <= plan.disk_gb && !app.resize;
}

export async function createOrRecover(api, plan, operation) {
  const { key, owner, previous, clear, recheck } = operation;
  let app;
  if (previous) {
    try { app = await api.creation(key); }
    catch (error) {
      // No reservation yet. Only the existing key can be retried, and the caller has
      // already obtained approval and checked the owner and the complete plan.
      if (!(error instanceof ApiError && error.status === 404)) throw unsafe();
    }
    if (app && !matchesCreation(app, plan, key)) throw conflict();
    if (app?.status === 'failed' && ['setup_failed', 'setup_interrupted', 'no_capacity'].includes(app.failure)) app = null;
    recheck();
  }
  if (!app) {
    try { app = await api.createApp(plan, { key, owner, recheck }); }
    catch (error) {
      if (error instanceof CreationError) throw error;
      if (error instanceof ApiError && error.status < 500) {
        if (!previous) clear();
        throw error;
      }
      // Both POST replies could have been lost. Reading the outcome never repeats setup.
      try { app = await api.creation(key); } catch { throw error; }
      if (app?.status === 'failed') throw error;
    }
  }
  if (!matchesCreation(app, plan, key) || !['booting', 'ready'].includes(app.status)) throw conflict();
  clear();
  return app;
}
