// cli-plugin/plugin/lib/shown.mjs
// This build's files folder and the two files in it, as the engine shows them to the AI and to the owner (piece WIN1b).
// constants.mjs may import nothing, so it keeps the form every system but Windows has always had (~/.doorway/ssh_config:
// FILES_SHOWN, SSH_CONFIG_SHOWN and KNOWN_HOSTS_SHOWN there, which the guard hook and the tests read). Text that is
// built where the system is known asks the system layer instead (PLATFORM.shown): the other systems give the same words
// as constants.mjs, Windows gives the full path with backslashes, because Windows' ssh does not expand ~ in the
// argument of -F (os-check.md D5e). Same names as in constants.mjs, so a caller changes only its import line.

import { FILES_DIR } from './constants.mjs';
import { PLATFORM } from './platform/index.mjs';

// A path under the home folder, as this system shows it. A system without a layer of its own (nothing runs there)
// gets the usual ~/ form.
export const shownPath = relative => (typeof PLATFORM.shown === 'function' ? PLATFORM.shown(relative) : `~/${relative}`);
// A path inside a command shown to people, quoted when it needs it.
export const quotedPath = file => (typeof PLATFORM.quoted === 'function' ? PLATFORM.quoted(file) : file);

export const FILES_SHOWN = shownPath(FILES_DIR);
export const SSH_CONFIG_SHOWN = shownPath(`${FILES_DIR}/ssh_config`);
export const KNOWN_HOSTS_SHOWN = shownPath(`${FILES_DIR}/known_hosts`);
// The path of the settings file as it stands after -F in a command shown to people (quoted when it has a space).
export const SSH_CONFIG_ARG = quotedPath(SSH_CONFIG_SHOWN);
