// cli-plugin/plugin/lib/project.mjs
// The one folder a tool may look at (attack/safety.md findings 3 and 4). The AI names project_dir, and the guard
// never checks the plugin's own tools, so the engine itself refuses any folder but the project the AI tool gave it
// (or a folder inside it), and never looks at the home folder or above it, the plugin's own folder, or the folders
// that hold the SSH key and this build's files. doorway_inspect and doorway_keys call it before they read anything.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MOVED_FROM, paths as pathsFor } from './constants.mjs';
import { callFolder } from './guardmark.mjs';
import { HOST } from './host/index.mjs';

// The plugin's own folder: lib/ sits inside it in the repository and in every built tree.
export const PLUGIN_DIR = fileURLToPath(new URL('..', import.meta.url));

// A folder's identity on disk: device and inode, so "the same folder" never depends on how its path is spelled
// (letter case on a disk that ignores it, a drive letter's case, a link). Some disks report no inode (0, for example
// FAT and some network shares on Windows): then the real paths are compared part by part, ignoring letter case
// except on Linux, whose disks almost always keep it.
function where(p) {
  const s = fs.statSync(p, { bigint: true });
  return { path: p, dev: s.dev, ino: s.ino, dir: s.isDirectory() };
}
const fold = p => (process.platform === 'linux' ? p : p.toLowerCase());
function same(a, b) {
  if (a.ino && b.ino) return a.dev === b.dev && a.ino === b.ino;
  return fold(path.resolve(a.path)) === fold(path.resolve(b.path));
}
// p itself and every folder above it, up to the disk's root (p is already a real path, so no link is followed).
function chain(p) {
  const out = [];
  for (let at = p; ; at = path.dirname(at)) {
    try { out.push(where(at)); } catch { /* a folder above that can't be read: it can't be compared */ }
    if (path.dirname(at) === at) return out;
  }
}
// b is a, or lies inside a.
const within = (a, b) => chain(b.path).some(x => same(x, a));

// The real path, in the disk's own letter case (the system's realpath); Node's own walk where the system's fails on
// a path it can still read (some Windows drives).
function realPath(p) {
  try { return fs.realpathSync.native(p); }
  catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw e; return fs.realpathSync(p); }
}
// The real path of a folder that exists, or null when there is nothing there.
function resolved(p) {
  try { return where(realPath(p)); }
  catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw new Error(`Doorway can't open the folder ${p}.`);
  }
}
const existing = p => { try { return p ? where(realPath(p)) : null; } catch { return null; } };

// Whether a path that is not there (or can't be opened) really leads into the project folder, decided by where it leads
// and not by how it is spelled: go up to the deepest part that is there at all (a link counts as there, even when it leads
// nowhere) and take that part's real place. A link whose end can't be found, or a part whose place can't be told, leads
// nowhere known, so it reads as outside. The walk is as long as the path is deep.
function leadsInside(target, session) {
  for (let at = target; ; at = path.dirname(at)) {
    const top = path.dirname(at) === at;
    let link;
    try { link = fs.lstatSync(at).isSymbolicLink(); } catch { if (top) return false; continue; }   // not there: look one level up
    try { return within(session, where(realPath(at))); }
    catch { if (link || top) return false; }                                                       // a part that is no link but can't be read: its parent says
  }
}

// Why a folder is no project folder, in a few words, or null. Never names a file inside those folders.
function badPlace(at, { home, pluginRoot, protect }) {
  if (path.dirname(at.path) === at.path) return 'it is the top of the disk';
  if (home && same(at, home)) return 'it is your home folder';
  if (home && within(at, home)) return 'it holds your home folder';
  if (pluginRoot && within(pluginRoot, at)) return same(at, pluginRoot) ? "it is the Doorway plugin's own folder" : "it lies inside the Doorway plugin's own folder";
  for (const [dir, name] of protect) {
    if (!dir) continue;
    if (same(at, dir)) return `it is ${name}`;
    if (within(dir, at)) return `it lies inside ${name}`;
    if (within(at, dir)) return `it holds ${name}`;
  }
  return null;
}

// The real path of the folder a tool may look at, or an Error with one sentence for the owner.
// given: the folder the AI tool handed the engine. asked: the tool's project_dir, if any; a relative one is read
// from given. home, sshDir, filesDir: from paths(); movedFrom: where an older build kept its files. says: where the
// folders are the owner's choices and not a session's (toolProjectFolder, desktop layer only), the sentences to say
// instead of the session ones: outside() for a folder outside, badSession(why) for a chosen folder that is no project.
// sessionIsNoProject: the folder given is a connected folder, not a session's own, so it is not judged as the project (the app's
// own session on the computer, toolProjectFolder).
export function projectFolder({ asked, given, home, sshDir, filesDir, movedFrom, pluginRoot = PLUGIN_DIR, says = {}, sessionIsNoProject = false }) {
  if (asked !== undefined && asked !== null && typeof asked !== 'string') throw new Error('The project folder must be given as a path.');
  if (!given) throw new Error('Doorway was not told which folder this session works in: start the session in the project\'s own folder.');
  const session = resolved(given);
  if (!session) throw new Error(`There is no folder at ${given}.`);
  let chosen = session;
  if (asked) {
    const target = path.resolve(session.path, asked);
    const outside = says.outside ? new Error(says.outside()) : new Error(`Doorway looks only at this session's project, ${session.path}: open the other project in its own session.`);
    // "Nothing there" and "can't open" are said only for a path that really leads into the project (leadsInside). For
    // any other path the one sentence is the same whether something is there or not, so the answer never tells the AI
    // what exists elsewhere on the disk (in some AI tools the engine is the AI's only view of this computer).
    try { chosen = resolved(target); } catch (e) { throw leadsInside(target, session) ? e : outside; }
    if (!chosen) throw leadsInside(target, session) ? new Error(`There is no folder at ${target}.`) : outside;
    if (!within(session, chosen)) throw outside;
  }
  const places = { home: existing(home), pluginRoot: existing(pluginRoot),
    protect: [[existing(sshDir), 'the folder of your SSH keys'], [existing(filesDir), "the folder of Doorway's own files"],
      [existing(movedFrom), "the folder of Doorway's own files"]] };
  const why = badPlace(chosen, places);
  if (why) throw new Error(`Doorway won't look in this folder: it is not a project folder (${why}).`);
  const sessionWhy = chosen === session || sessionIsNoProject ? null : badPlace(session, places);
  if (sessionWhy) throw new Error(says.badSession ? says.badSession(sessionWhy) : `This session's folder is not a project folder (${sessionWhy}): start the session in the project's own folder.`);
  if (!chosen.dir) throw new Error(`${chosen.path} is a file, not a folder.`);
  return chosen.path;
}

// Where the owner's folders are the only folders (the desktop layer: HOST.folders, the folders chosen in the extension's
// settings), the one of them that asked, a project_dir, is or lies in; its sentence when there is none. Compared as
// folders are everywhere here (device and inode, then the real path); a path that does not exist reads as inside when
// its spelling puts it inside a chosen folder, and otherwise is outside, with the same sentence whether something is
// there or not. A link from inside a chosen folder to the outside is found by projectFolder, which compares real paths
// (and, for a name that is not there behind such a link, where the deepest part that is there really leads).
function chosenFolderOf(host, asked) {
  const words = host.words;
  if (!host.folders.length) throw new Error(words.noFolders);
  if (asked === undefined || asked === null || asked === '') throw new Error(words.needsProjectDir);
  if (typeof asked !== 'string') return host.folders[0];       // projectFolder says "must be given as a path"
  if (!path.isAbsolute(asked)) throw new Error(words.needsProjectDir);
  const found = folderHolding(host.folders, asked);
  if (found) return found;
  throw new Error(words.outsideFolders(host.folders));
}

// The one of these folders that asked, an absolute path, is or lies in, as its real path; null when none.
function folderHolding(folders, asked) {
  const real = existing(asked), spelled = path.resolve(asked);
  for (const given of folders) {
    const chosen = existing(given);
    if (!chosen) continue;
    if (real && within(chosen, real)) return chosen.path;
    for (const base of new Set([chosen.path, path.resolve(given)])) {
      const rel = path.relative(fold(base), fold(spelled));
      if (rel === '' || !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))) return chosen.path;
    }
  }
  return null;
}

// Cowork's virtual machine (the layer's taskLayout, host/cowork.mjs): the session's folder is never the project, the task's folders
// below mnt/ are (and, in the app's own session on the computer, the folders the person connected). Like chosenFolderOf, but a relative project_dir is read from the session folder, and the sentences name
// the task's folders. Returns { folder, says } for projectFolder.
function taskFolderOf(host, layout, asked) {
  const words = host.words;
  // The app's own session on the computer (layout.host): the task's folders are <S>/outputs and the folders of the app's
  // record, which may be not known (layout.recorded null). A refusal that rests on the record (and on a project_dir that
  // was given) is marked: the app writes the record about a second after a folder is connected, so toolProjectFolderLater
  // reads it once more before it stands.
  const byList = message => Object.assign(new Error(message), { byRecord: Boolean(layout.host) && typeof asked === 'string' && asked !== '' });
  if (layout.host && !layout.folders) throw new Error(words.noTaskList);        // not even a session folder was found
  if (asked === undefined || asked === null || asked === '') throw new Error(words.needsTaskProjectDir(layout.folders));
  const outside = () => words.outsideTaskFolders(layout.folders);
  // No list to tell the folders by: outputs is known, anything else says so.
  const refused = () => (layout.host && layout.recorded === null ? words.noTaskList : outside());
  if (typeof asked !== 'string') {
    if (layout.host) throw new Error('The project folder must be given as a path.');
    return { folder: layout.session, says: { outside } };   // projectFolder says "must be given as a path"
  }
  // A relative project_dir is read from the virtual machine's session folder; in the app's own session there is no folder to read it from.
  if (layout.host && !path.isAbsolute(asked)) throw new Error(outside());
  const target = path.resolve(layout.host ? path.parse(asked).root : layout.session, asked);
  if (layout.host) {
    // Outputs first. Anything else in the folder that holds <S> (every session's folder, the app's plugins and memory) is
    // outside, also where a connected folder (a home folder) holds <S>.
    const inOutputs = folderHolding([layout.outputs], target);
    if (inOutputs) return { folder: inOutputs, target, says: { outside }, projectOnly: true };
    if (folderHolding([layout.parent], target)) throw new Error(outside());   // no folder the person connects later changes that
  }
  const folder = folderHolding(layout.folders, target);
  if (!folder) throw byList(refused());
  // In the app's own session the folder that holds the project is a connected folder, even a home folder that holds <S>: the
  // rule "the session's folder is no project" is the app's host-cwd, never a connected folder.
  // A folder that holds <S> holds the app's own session data (a sync would copy every task's conversation): no project. Said
  // after projectFolder has judged it, so the home folder itself still gets badPlace's sentence.
  return { folder, target, says: { outside }, ...(layout.host ? { projectOnly: true, holdsSession: root => { if (folderHolding([root], layout.session)) throw new Error(outside()); } } : {}) };
}

// What a tool of tools/ calls: its ctx (the folder the AI tool gave, and paths(); tests may give an empty paths) and
// the call's project_dir. In a package whose calls carry the guard's mark (Codex), the folder the AI tool gave is the
// session folder of this call's mark (guardmark.mjs), not one folder for the whole engine. In the Cowork package inside
// Cowork's virtual machine, the folder is the task's folder that project_dir is or lies in (taskFolderOf). In a package whose owner
// chooses the folders (HOST.folders, the desktop layer) and where neither gave one, it is the owner's folder that
// project_dir is or lies in. host and layout (the system and the /sessions folder, for taskLayout): only tests give them.
export function toolProjectFolder(ctx, asked, host = HOST, layout = {}) {
  const p = ctx.paths?.home ? ctx.paths : pathsFor();
  let given = callFolder() ?? ctx.projectDir, says;
  const tasks = given ? host.taskLayout?.(given, layout) ?? null : null;
  if (tasks) {
    const found = taskFolderOf(host, tasks, asked);
    const root = projectFolder({ asked: found.target ?? asked, given: found.folder, home: p.home, sshDir: p.sshDir, filesDir: p.doorway,
      movedFrom: MOVED_FROM ? path.join(p.home, MOVED_FROM) : null, says: found.says, ...(found.projectOnly ? { sessionIsNoProject: true } : {}) });
    found.holdsSession?.(root);
    return root;
  }
  if (!given && host.folders) {
    given = chosenFolderOf(host, asked);
    says = { outside: () => host.words.outsideFolders(host.folders), badSession: host.words.badChosenFolder };
  }
  return projectFolder({ asked, given, home: p.home, sshDir: p.sshDir, filesDir: p.doorway,
    movedFrom: MOVED_FROM ? path.join(p.home, MOVED_FROM) : null, ...(says ? { says } : {}) });
}

// How long the engine waits, once, before a refusal that rests on the app's record of the connected folders stands (the
// app writes that record about a second after a folder is connected, by a reading of its code; the running Claude Code's
// environment never changes). layout.waitMs: tests set it to 0.
export const RECORD_WAIT_MS = 1200;

// toolProjectFolder for the tools (they are async): in the app's own session on the computer, a project_dir that is not
// in the record's folders, a record that names none yet, or one that can't be read, is read once more after RECORD_WAIT_MS
// and decided from the second reading. Only on the way to a refusal, never before a call that is fine at the first
// reading, and one wait per call at most. Everywhere else it is toolProjectFolder.
export async function toolProjectFolderLater(ctx, asked, host = HOST, layout = {}) {
  try { return toolProjectFolder(ctx, asked, host, layout); } catch (e) {
    if (!e?.byRecord) throw e;
    await new Promise(resolve => setTimeout(resolve, layout.waitMs ?? RECORD_WAIT_MS));
    return toolProjectFolder(ctx, asked, host, layout);
  }
}
