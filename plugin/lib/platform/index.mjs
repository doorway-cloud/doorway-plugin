// cli-plugin/plugin/lib/platform/index.mjs
// The system layer: one object per operating system, with everything the plugin needs to know about it.
// PLATFORM is this process's. Imported at start-up, so it only picks an object; the work is in each system's file.

import { DARWIN } from './darwin.mjs';
import { LINUX, PLAIN_LINUX, WSL } from './linux.mjs';
import { WIN32 } from './win32.mjs';

const KNOWN = { darwin: DARWIN, linux: LINUX, win32: WIN32 };
// Names for the systems Node.js reports that have no file of their own; any other id is shown as it is.
const NAMES = { freebsd: 'FreeBSD', openbsd: 'OpenBSD', aix: 'AIX', sunos: 'SunOS' };

export function platformFor(id = process.platform) {
  return KNOWN[id] || Object.freeze({ id, label: NAMES[id] || id, supported: false });
}

// The systems that have a file of their own, in the order the refusal names them. The list is fixed (plain Linux and
// WSL both in it, whichever this computer is), so the refusal names the same systems on every computer.
export const LAYERS = Object.freeze([DARWIN, PLAIN_LINUX, WSL, WIN32]);

// The one line a system that isn't open gets, before anything else runs: it names the systems this build is open
// on (open is the build's list of keys; layers only for a test), so ["mac"] gives "needs a Mac".
export function refusal(system, open, layers = LAYERS) {
  const words = layers.filter(l => l.supported && l.key && open.includes(l.key)).map(l => l.needs);
  if (!words.length) return 'The Doorway beta is not open on any system in this build.';
  const needs = words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`;
  return `The Doorway beta needs ${needs}; this computer runs ${system.label}.`;
}

export const PLATFORM = platformFor();
