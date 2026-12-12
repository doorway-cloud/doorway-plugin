// cli-plugin/plugin/lib/sync/server-script.mjs
// The fixed bash script that finishes a copy made with the pack (piece S1b) on the app's server: it checks the pack
// and lets the server's own rsync copy it into /srv/app/source with today's options, so the trash, owners, modes and
// times come out as with the laptop's rsync. The server image is not changed: the engine sends this text with each
// copy (transport-pack.mjs), and the server keeps nothing of it.
//
// The text is a constant, made once when this module loads, from this file and from the code's own leave-out lists
// (leave-outs.mjs). Nothing from the AI and nothing from the project is ever put into it. What changes per run comes
// as eight arguments the engine makes itself (serverArgs below), and the script checks each again by pattern. The
// caller's leave-outs and the walk's exact paths travel inside the pack as two list files, and the script takes a
// line only when it is a plain name (design rule 12), writes it into an rsync exclude file and never into a command.
//
// Relied on in the server image (vm-image at 5e0d3be): dev's home is /srv/app/home/dev on the data disk mounted at
// /srv/app, mode 0700 (build/doorway-users.sh, files/usr/local/sbin/doorway-layout); dev's shell is bash and its
// umask 0002 (the GECOS umask=0002 that pam_umask reads); doorway-trash-clean empties only /srv/app/trash; the image
// installs rsync and acl (build/os.sh) on Ubuntu 26.04, whose base has coreutils (sha256sum, base64, head),
// util-linux (flock), tar, gzip, findutils and an awk.
// The waiting folders live in dev's home, which neither the trash clean-up nor the app (user app) touches.

import { VM_SOURCE_DIR, VM_TRASH_DIR } from '../constants.mjs';
import { BRING_NAMES, BUILD_FOLDERS, excludeArgs } from './leave-outs.mjs';
import { LIST_NAMES, PROJECT } from './pack.mjs';

export const VM_DEV_HOME = '/srv/app/home/dev';
export const WAITING = `${VM_DEV_HOME}/.doorway-incoming`;    // one folder per run below it, mode 0700
export const LOCK = `${VM_DEV_HOME}/.doorway-sync.lock`;
export const SCRIPT_NAME = 'doorway-sync';                       // the script's $0, and the start of its lines
export const BUSY_EXIT = 75;                                     // another copy holds the lock
export const LIST_LIMIT = 1100;                                  // lines in the two lists: 50 leave-outs and 1,000 finds, with room
export const FORMS = Object.freeze(['binary', 'base64']);
// Every program the script runs (bash's own commands aside), looked up only on its own PATH=/usr/bin:/bin.
export const PROGRAMS = Object.freeze(['flock', 'mkdir', 'find', 'rm', 'df', 'awk', 'head', 'wc', 'tr', 'cut', 'sha256sum', 'base64', 'tar', 'gzip', 'rsync']);

// The patterns of the code's own leave-outs, as rsync arguments: the always list (excludeArgs with every build
// folder brought along is exactly that list) and the build folders, each with its place in the bring flags.
const ALWAYS_ARGS = excludeArgs({ bring: [...BRING_NAMES] });
const BUILD = BRING_NAMES.map(key => `--exclude=${BUILD_FOLDERS[key]}`);
for (const a of [...ALWAYS_ARGS, ...BUILD, WAITING, LOCK, VM_SOURCE_DIR, VM_TRASH_DIR]) {
  if (!/^[A-Za-z0-9._*/[\]=-]+$/.test(a)) throw new Error(`the server script can't hold ${a}`);
}
const q = s => `'${s}'`;                                         // checked above: no quote, no space, nothing a shell reads in quotes

// One line per build folder: its exclude, unless its bring flag (one 0 or 1 per BRING_NAMES entry) is 1.
const buildLines = BUILD.map((arg, i) => `case $BRING in ${'?'.repeat(i)}0*) set -- "$@" ${q(arg)} ;; esac`).join('\n');

export const SERVER_SCRIPT = String.raw`#!/bin/bash
# ${SCRIPT_NAME}: the server's half of a Doorway copy made without rsync on the laptop. The Doorway engine sends this
# text with every copy and the pack on standard input; nothing of it is kept here. Arguments, all made by the engine
# and checked again below: run id, sha256 of the pack, pack bytes, entries, file bytes, trash stamp, bring flags, form.
set -euo pipefail
export LC_ALL=C
PATH=/usr/bin:/bin
umask 0002
cd /

STEP='checking the arguments'
say() { printf '${SCRIPT_NAME}: %s\n' "$1"; }
stop() { trap - ERR; say "$2"; exit "$1"; }
failed() { trap - ERR; say "the step '$STEP' failed with exit code $1; nothing in the app's source was changed."; exit 70; }
trap 'failed $?' ERR
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

[ "$#" -eq 8 ] || stop 64 'the engine sent the wrong number of arguments; nothing was copied.'
RUN=$1; SHA=$2; PACKBYTES=$3; COUNT=$4; SIZE=$5; STAMP=$6; BRING=$7; FORM=$8
[[ $RUN =~ ^[a-f0-9]{32}$ ]] || stop 64 'the run id is not 32 hex digits; nothing was copied.'
[[ $SHA =~ ^[a-f0-9]{64}$ ]] || stop 64 'the checksum is not 64 hex digits; nothing was copied.'
[[ $PACKBYTES =~ ^[1-9][0-9]{0,14}$ ]] || stop 64 'the pack size is not a number; nothing was copied.'
[[ $COUNT =~ ^[1-9][0-9]{0,8}$ ]] || stop 64 'the entry count is not a number; nothing was copied.'
[[ $SIZE =~ ^(0|[1-9][0-9]{0,14})$ ]] || stop 64 'the file size sum is not a number; nothing was copied.'
[[ $STAMP =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || stop 64 'the trash folder stamp is not in its form; nothing was copied.'
[[ $BRING =~ ^[01]{${BRING_NAMES.length}}$ ]] || stop 64 'the bring flags are not in their form; nothing was copied.'
[[ $FORM =~ ^(binary|base64)$ ]] || stop 64 'the form of sending is not known; nothing was copied.'

# The programs this script runs, found only on the PATH set above (never the login shell's): each must be there
# before anything is written. tar runs gzip itself to read the pack.
STEP='finding the programs'
for PROGRAM in ${PROGRAMS.join(' ')}; do
  command -v "$PROGRAM" > /dev/null || stop 69 "the server has no $PROGRAM on /usr/bin:/bin, which this copy needs; nothing was copied."
done

STEP='taking the lock'
[ -d ${q(VM_DEV_HOME)} ] && [ ! -L ${q(VM_DEV_HOME)} ] || stop 69 'the server has no home folder for dev; nothing was copied.'
exec 9>>${q(LOCK)}
flock -n 9 || stop ${BUSY_EXIT} 'another copy to this app is running, so nothing was changed: wait for it to end, then copy again.'

STEP='clearing old waiting folders'
[ ! -L ${q(WAITING)} ] || stop 69 'the waiting folder on the server is a link; nothing was copied.'
mkdir -p -m 700 -- ${q(WAITING)}
find ${q(WAITING)} -mindepth 1 -maxdepth 1 -mmin +60 -exec rm -rf -- {} +

STEP='making the waiting folder'
W=${q(WAITING)}/$RUN
mkdir -m 700 -- "$W"
trap 'cd /; rm -rf -- "$W"' EXIT

# The pack, the unpacked tree and rsync's new copies in the source can be on the disk at once: the pack and twice
# the files' bytes, 8 KiB more per entry for the disk's blocks (each entry takes at least one 4 KiB block, in the
# waiting folder and again in the source), and 64 MiB left over for the app's own writes meanwhile.
STEP='checking the free space'
AVAIL=$(df -Pk -- "$W" | awk 'NR == 2 { print $4 }')
[[ $AVAIL =~ ^[0-9]+$ ]] || stop 70 'Doorway could not read the free space on the data disk; nothing was copied.'
NEED=$(( (PACKBYTES + 2 * SIZE) / 1024 + COUNT * 8 + 65536 ))
[ "$AVAIL" -ge "$NEED" ] || stop 73 "the app's data disk has too little free space for this copy, so nothing was copied: it needs about $(( NEED / 1024 + 1 )) MB free."

STEP='receiving the pack'
P=$W/pack
if [ "$FORM" = base64 ]; then
  base64 -d -i | head -c "$(( PACKBYTES + 1 ))" > "$P" || stop 66 'the pack did not arrive whole; nothing was copied.'
else
  head -c "$(( PACKBYTES + 1 ))" > "$P" || stop 66 'the pack did not arrive whole; nothing was copied.'
fi
GOT=$(wc -c < "$P" | tr -d ' ')
[ "$GOT" = "$PACKBYTES" ] || stop 66 'the pack did not arrive whole (it was cut off, or longer than the engine said); nothing was copied.'

STEP='checking the checksum'
SUM=$(sha256sum < "$P" | cut -d ' ' -f 1)
[ "$SUM" = "$SHA" ] || stop 66 'the checksum of the pack is wrong; nothing was copied.'

# Every name is one of the two lists, the project folder or below it, with no . or .. part; the only kinds are
# files, folders and links, and every link comes after every file and folder, so nothing is written through a link.
STEP='listing the pack'
tar -tzf "$P" --quoting-style=escape > "$W/names"
tar -tvzf "$P" --quoting-style=escape > "$W/kinds"
NAMES=$(awk -v f=${q(LIST_NAMES.folders)} -v p=${q(LIST_NAMES.paths)} -v top=${q(`${PROJECT}/`)} '
  { n++ }
  $0 == f || $0 == p || $0 == top { next }
  substr($0, 1, length(top)) != top { bad = 1 }
  ("/" $0 "/") ~ /\/\.\.?\// { bad = 1 }
  END { if (bad) exit 1; print n + 0 }' "$W/names") || stop 65 'the pack holds a name Doorway does not send; nothing was copied.'
KINDS=$(awk '
  { n++; t = substr($0, 1, 1) }
  t == "-" { files++ }
  t != "-" && t != "d" && t != "l" { bad = 1 }
  t == "l" { links = 1; next }
  links { bad = 1 }
  END { if (bad) exit 1; print n + 0, files + 0 }' "$W/kinds") || stop 65 'the pack holds a kind of entry Doorway does not send, or a link before a file; nothing was copied.'
read -r KN KF <<< "$KINDS"
[ "$NAMES" = "$COUNT" ] && [ "$KN" = "$COUNT" ] || stop 65 'the pack does not hold the number of entries the engine said; nothing was copied.'
[ "$KF" -ge 3 ] || stop 65 'the pack holds no file of the project; an empty pack is never copied, so nothing was changed.'

STEP='unpacking'
U=$W/u
mkdir -m 700 -- "$U"
# Unpacked in a UTF-8 locale, so tar writes a name from a pax header byte for byte as the laptop sent it. GNU tar
# refuses absolute names and .. parts by itself; the owners in the pack are never kept, and the modes are masked.
# Folder times are set only at the end (--delay-directory-restore), so a file written into a folder after tar has
# set that folder's time cannot move it (the pack's order is depth first as well, pack.mjs).
LC_ALL=C.UTF-8 tar -xzf "$P" -C "$U" --no-same-owner --no-same-permissions --no-overwrite-dir --delay-directory-restore
rm -f -- "$P"
GOT=$(find "$U" -mindepth 1 -print0 | tr -dc '\000' | wc -c | tr -d ' ')
[ "$GOT" = "$COUNT" ] || stop 65 'the unpacked files do not match the pack; nothing was copied.'
[ -d "$U/${PROJECT}" ] && [ ! -L "$U/${PROJECT}" ] || stop 65 'the pack has no project folder; nothing was copied.'

STEP='reading the leave-outs'
BADLINE='the list of leave-outs has a line that is not a plain name; nothing was copied.'
EX=$W/excludes
: > "$EX"
LINES=0
for LIST in ${q(LIST_NAMES.folders)} ${q(LIST_NAMES.paths)}; do
  [ -f "$U/$LIST" ] && [ ! -L "$U/$LIST" ] || stop 65 'the pack has no list of leave-outs; nothing was copied.'
  while IFS= read -r NAME || [ -n "$NAME" ]; do
    LINES=$(( LINES + 1 ))
    [ "$LINES" -le ${LIST_LIMIT} ] || stop 65 'the list of leave-outs is too long; nothing was copied.'
    [[ $NAME =~ ^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$ ]] || stop 65 "$BADLINE"
    case "/$NAME/" in */./*|*/../*|*/-*) stop 65 "$BADLINE" ;; esac
    if [ "$LIST" = ${q(LIST_NAMES.folders)} ]; then printf '/%s/\n' "$NAME" >> "$EX"; else printf '/%s\n' "$NAME" >> "$EX"; fi
  done < "$U/$LIST"
done

# Only now the server's own rsync, with today's options: what it replaces or removes goes to the trash folder.
STEP='copying with rsync'
set -- -rlt --delete --backup "--backup-dir=${VM_TRASH_DIR}/$STAMP" ${ALWAYS_ARGS.map(q).join(' ')}
${buildLines}
set -- "$@" "--exclude-from=$EX"
rsync "$@" "$U/${PROJECT}/" ${q(`${VM_SOURCE_DIR}/`)} || { CODE=$?; say "the server's rsync stopped with exit code $CODE part way through the copy; some files may be new already, and what it replaced is in the trash: copy again."; exit 71; }
say "done $STAMP $COUNT"
`;

// The patterns the script checks its arguments by, in order; the engine checks them too before ssh starts.
const ARG_PATTERNS = Object.freeze([/^[a-f0-9]{32}$/, /^[a-f0-9]{64}$/, /^[1-9][0-9]{0,14}$/, /^[1-9][0-9]{0,8}$/, /^(0|[1-9][0-9]{0,14})$/,
  /^[0-9]{8}T[0-9]{6}Z$/, new RegExp(`^[01]{${BRING_NAMES.length}}$`), /^(binary|base64)$/]);

// The script's eight arguments, from what the engine made: runId (32 hex digits), the pack's sha256, packBytes,
// entries and bytes (packProject), stamp (trashStamp), bring (the checked list), form (FORMS). Throws when one is
// not in its form, so a wrong one never reaches ssh.
export function serverArgs({ runId, sha256, packBytes, entries, bytes, stamp, bring = [], form }) {
  const flags = BRING_NAMES.map(n => (bring.includes(n) ? '1' : '0')).join('');
  const args = [runId, sha256, packBytes, entries, bytes, stamp, flags, form].map(String);
  args.forEach((a, i) => { if (!ARG_PATTERNS[i].test(a)) throw new Error(`Nothing was copied: the engine made a wrong argument for the server (${i + 1}).`); });
  return args;
}

// The script as base64 text: letters, digits, + / and =, which no shell reads as anything but a word.
export const SCRIPT_BASE64 = Buffer.from(SERVER_SCRIPT, 'utf8').toString('base64');

// The one command ssh hands to dev's login shell (bash) on the server: decode the fixed text and run it with the
// checked arguments, standard input left to the pack. Nothing else is ever on this line.
export function remoteCommand(args) {
  if (args.length !== ARG_PATTERNS.length || args.some((a, i) => !ARG_PATTERNS[i].test(a))) throw new Error('not the server script\'s arguments');
  return `bash -c "$(printf %s ${SCRIPT_BASE64} | base64 -d)" ${SCRIPT_NAME} ${args.join(' ')}`;
}

// What the script printed: { done: true } when its last line is "doorway-sync: done <stamp> <entries>" for this
// run, else { done: false, said: its last line of its own (without the name), or null }.
export function scriptAnswer(out, { stamp, entries }) {
  const lines = String(out || '').split('\n').map(l => l.trimEnd()).filter(Boolean);
  const own = lines.filter(l => l.startsWith(`${SCRIPT_NAME}: `)).map(l => l.slice(SCRIPT_NAME.length + 2));
  if (lines.at(-1) === `${SCRIPT_NAME}: done ${stamp} ${entries}`) return { done: true };
  return { done: false, said: own.length ? own.at(-1).replace(/[\x00-\x1f\x7f-\x9f]/g, '?').slice(0, 500) : null };
}
