// cli-plugin/plugin/lib/inspect.mjs
// Look at a local project and describe what Doorway needs to know to deploy it.
// It reads .env files to list key NAMES; values never leave this function.

import fs from 'node:fs';
import path from 'node:path';
import { BRAND, IDENTITY_ISSUER, SETTINGS, SUBDOMAIN_RE } from './constants.mjs';
import { searchIssuerFiles } from './inspect-search.mjs';
import { PLATFORM } from './platform/index.mjs';

const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next', '.doorway']);
const SOURCE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rb', '.go']);
const MAX_FILES = 300, MAX_BYTES = 256 * 1024;
const HEAVY = ['next', 'nuxt', '@remix-run/node', 'puppeteer', 'playwright', '@tensorflow/tfjs-node', 'torch', 'tensorflow', 'transformers', 'scikit-learn'];
const REFUSED = /^(PATH|HOME|USER|LOGNAME|SHELL|PWD|OLDPWD|IFS|ENV|BASH_ENV|PORT|TERM|LANG|CREDENTIALS_DIRECTORY|(LD|BASH|SYSTEMD|DOORWAY|LISTEN|NOTIFY)_.*)$/;

// What the beta can't do (step 4, part 5): visitors still sign in at the gate when public signup is enabled,
// so a call from another server (a webhook, a public API) or a visitor who isn't signed in (a public page) never
// reaches the app. The signs are simple ones the owner can be told; a false alarm only adds a sentence, and
// nothing here stops a deploy.
const WEBHOOK_PACKAGES = ['@octokit/webhooks', 'probot', 'svix', 'discord-interactions'];   // they exist to receive webhooks
const STRIPE_CHECK = /\.constructEvent(Async)?\(|\.construct_event\(|stripe-signature/i;     // Stripe's webhook check
const OPEN_CORS = [/Access-Control-Allow-Origin['"]?\s*[,:=]\s*['"]\*['"]/i, /\borigin\s*:\s*['"]\*['"]/,
  /allow_origins\s*=\s*\[\s*['"]\*['"]\s*\]/, /CORS_(ALLOW_ALL_ORIGINS|ORIGIN_ALLOW_ALL)\s*=\s*True/];
const SITEMAP_PACKAGES = ['sitemap', 'next-sitemap'];
const SITEMAP_FILES = ['sitemap.xml', 'public/sitemap.xml', 'static/sitemap.xml'];
const MAX_SIGNS = 3;
const LIMITS = {
  webhooks: ['receives webhooks', 'no webhook from Stripe, GitHub or another service reaches the app'],
  public_api: ['lets other websites call it', 'no other website or program can call it'],
  public_pages: ['has pages meant for everyone', 'only signed-in people see its pages (search engines see none)'],
};

// A route like '/api/webhooks/stripe' or Django's 'stripe/webhook/'. A full URL is an outbound call (a Slack or
// Discord webhook the app posts to), and './webhooks' is an import: neither counts.
const webhookRoute = text => [...text.matchAll(/(['"`])([\w\-/:{}<>*.$\[\]]{2,200})\1/g)]
  .some(([, , s]) => /webhook/i.test(s) && s.includes('/') && !s.includes('//') && !s.startsWith('.'));

const joinAnd = list => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
// A file's path as the owner sees it: no control characters, never very long.
const shownPath = rel => rel.replace(/[\x00-\x1f\x7f-\x9f]/g, '?').slice(0, 120);
// A name in a beta_limits sign, which the AI repeats to the owner: one file or folder name, never a path, with any
// character other than a letter, a digit, '.', '_', '/' or '-' made '_', cut at 40 characters. A project's file
// names are its own text, and a longer or freer one could carry an instruction into Doorway's answer.
const signName = name => name.replace(/[^A-Za-z0-9._/-]/g, '_').slice(0, 40);
// The file a sign is about, by its base name; a file found only by its folder's name is named by that folder.
const fileSign = rel => {
  const parts = rel.split(path.sep);
  if (/webhook/i.test(parts.at(-1))) return `a file named ${signName(parts.at(-1))}`;
  const folder = parts.slice(0, -1).findLast(p => /webhook/i.test(p));
  return `a file in a folder named ${signName(folder)}`;
};

// The beta_limits field of doorway_inspect, from the signs found for each limit; null when there are none.
export function betaLimits(signs) {
  const needs = Object.keys(LIMITS).filter(k => signs[k]?.length);
  if (!needs.length) return null;
  const seen = needs.flatMap(k => signs[k]).filter((s, i, all) => all.indexOf(s) === i);
  const shown = seen.slice(0, MAX_SIGNS).join('; ') + (seen.length > MAX_SIGNS ? `; and ${seen.length - MAX_SIGNS} more` : '');
  return {
    needs,
    signs: seen.slice(0, 10),
    tell_the_owner: `This project looks like it ${joinAnd(needs.map(k => LIMITS[k][0]))} (${shown}). ` +
      `${BRAND} requires Google sign-in even for public signup, so ${joinAnd(needs.map(k => LIMITS[k][1]))}. ` +
      'You can still deploy the rest of the app.',
  };
}

// An identity helper from another Doorway (0.9.1). A project may carry the identity helper the skill copied in for
// another Doorway (the first production app kept the team's test Doorway's), and a helper that trusts another
// Doorway's sign-in refuses this one's identity notes.
// - In code, the issuer shows in the helper's default (`process.env.DOORWAY_ISSUER || '<issuer>'` in
//   doorway-identity.mjs, `ISSUER = "<issuer>"` in doorway_identity.py) and where code passes one (`issuer="<issuer>"`,
//   `issuer: '<issuer>'`). Only a helper, or a file that is Doorway identity code, is looked at, and there only an
//   origin on a Doorway sign-in host counts (this issuer's host, or one with its first label on its site), so an
//   app's other sign-ins (accounts.google.com) and Doorway's other addresses (the dashboard) are never named.
// - In the Procfile, any DOORWAY_ISSUER=<value> of the form http(s)://host[:port][/path][?query], scheme in lowercase,
//   that isn't this issuer exactly counts, whatever its site: any other value makes the helper refuse every note. A
//   value that is a shell variable, such as $ISS, isn't checked.
// .env files are never read for it. Each edit is built so that it never touches a longer URL or another variable.
const IDENTITY_FILE = /^doorway[-_]identity\.(mjs|cjs|js|ts|py)$/i;
const IDENTITY_CODE = /doorway[-_]identity|__doorway\/jwks\.json|DOORWAY_ISSUER/i;
const ISSUER_URL = 'https:\\/\\/[A-Za-z0-9.-]{1,200}(?:\\/[\\w.~%/-]{0,200})?';
const ISSUER_IN_CODE = new RegExp(`(?:\\bDOORWAY_|\\b)ISSUER\\b[^'"\`\\n]{0,60}(['"\`])(${ISSUER_URL})\\1`, 'gi');
// The Procfile also takes http and a query: a value like that is this sign-in written another way, or another site.
const PROCFILE_URL = 'https?:\\/\\/[A-Za-z0-9.-]{1,200}(?::\\d{1,5})?(?:\\/[\\w.~%/-]{0,200})?(?:\\?[\\w.~%&=-]{0,200})?';
const ISSUER_IN_PROCFILE = new RegExp(`\\bDOORWAY_ISSUER=(['"]?)(${PROCFILE_URL})\\1(?=\\s|$)`, 'gm');
const URL_GOES_ON = /[A-Za-z0-9._~/:?#%@-]/;      // a character after a URL that makes it a longer one
const hostOf = url => { try { return new URL(url).hostname; } catch { return null; } };
// The app's host that the Procfile's web line names (DOORWAY_APP_HOST=<host>, as the app rules write it), or null.
// Only a plain host name counts, lowercased, so no other Procfile text reaches the AI. It is the app's public address.
const APP_HOST_IN_WEB = /(?:^|[\s:])DOORWAY_APP_HOST=(['"]?)([^\s'"]{1,200})\1(?=\s|$)/;
const HOST_NAME = /^(?=.{4,120}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
export function appHostIn(procfileText) {
  const web = (procfileText ?? '').split(/\r?\n/).map(l => l.trim()).find(l => /^web\s*:/.test(l));
  const value = web ? APP_HOST_IN_WEB.exec(web)?.[2].toLowerCase() : null;
  return value && HOST_NAME.test(value) ? value : null;
}
// Every host that DOORWAY_APP_HOST names on the web line, in order, read more loosely than appHostIn: only for
// doorway_sync's check before a copy where a yes is asked (read at once). A shell gives the program the last of two
// values, so each counts. A value may also come after ; & | ( or a quote (as inside sh -c "..."), be quoted, be in
// capitals, or be a full address, a host with a port or a host with a trailing dot: each is brought to a plain
// lower-case host. A value that is then no plain host name (a shell variable, a word without a dot) is left out.
// A second reader reads a value as a shell does: quoted in parts, with a backslash, as $'...', after +=, or with a
// user part (u@host). Both readers count, so a host either one finds stops the copy. Each host is given once.
const APP_HOSTS_LOOSE = /(?:^|[\s:;&|("'])DOORWAY_APP_HOST=['"]?([^\s'";&|()`<>]{1,200})/g;
const APP_HOSTS_SHELL = /(?:^|[\s:;&|("'])DOORWAY_APP_HOST\+?=((?:[^\s;&|()`<>\\'"]|\\.|'[^']{0,200}'|"[^"\\]{0,200}"){1,200})/g;
const unquote = w => w.replace(/\$(?=')/g, '').replace(/\\(.)/g, '$1').replace(/['"]/g, '');
const plainHost = v => unquote(v).toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '').replace(/^[^@]*@/, '')
  .replace(/:\d{1,5}$/, '').replace(/\.+$/, '');
export function appHostsIn(procfileText) {
  const web = (procfileText ?? '').split(/\r?\n/).map(l => l.trim()).find(l => /^web\s*:/.test(l));
  if (!web) return [];
  const found = [APP_HOSTS_LOOSE, APP_HOSTS_SHELL].flatMap(re => [...web.matchAll(re)].map(m => [m.index, plainHost(m[1])]));
  return [...new Set(found.sort((a, b) => a[0] - b[0]).map(f => f[1]).filter(v => HOST_NAME.test(v)))];
}
export const procfileAppHosts = root => appHostsIn(read(path.join(root, 'Procfile')));

// Inspect helpers from the other environment and from before the domain change. Only a sign-in host on a
// known site counts. This is solely for proposing edits. Verification still requires the one exact issuer.
function signinHost(host, issuer) {
  const mine = hostOf(issuer);
  if (!host || !mine) return false;
  const site = mine.split('.').slice(-2).join('.');
  const sites = issuer === IDENTITY_ISSUER ? [site, SETTINGS.other_issuer_site] : [site];
  return host === mine || (host.startsWith(`${mine.split('.')[0]}.`) && sites.some(s => host.endsWith(`.${s}`)));
}

// The issuers a file names that aren't this one exactly: [{ value, quote, kind }], kind 'other' (another Doorway's
// sign-in), 'spelled' (this sign-in written another way, such as with a slash at the end) or 'foreign' (not a Doorway
// sign-in: only from the Procfile).
export function issuersIn(text, { procfile = false, issuer = IDENTITY_ISSUER } = {}) {
  const found = [];
  for (const [, quote, value] of text.matchAll(procfile ? ISSUER_IN_PROCFILE : ISSUER_IN_CODE)) {
    if (value === issuer || found.some(f => f.value === value && f.quote === quote)) continue;
    let origin = null;
    try { origin = new URL(value).origin; } catch { /* not a URL: a Procfile value still counts */ }
    // In code, only an address with no path counts. In the Procfile, DOORWAY_ISSUER is the issuer, so its host decides.
    const doorway = signinHost(hostOf(value), issuer) && (procfile || (origin !== null && (value === origin || value === `${origin}/`)));
    if (!procfile && !doorway) continue;
    found.push({ value, quote, kind: !doorway ? 'foreign' : hostOf(value) === hostOf(issuer) ? 'spelled' : 'other' });
  }
  return found.slice(0, 5);
}

// The edit that sets one issuer to this one, in code: every place the URL appears when it never goes on into a longer
// URL there (as in the helper, where the build changes every one, comments too), else only the quoted string.
function editFor(file, text, { value, quote }, issuer) {
  const alone = text.split(value).slice(1).every(rest => !URL_GOES_ON.test(rest.charAt(0)));
  return alone ? { file, find: value, replace: issuer } : { file, find: `${quote}${value}${quote}`, replace: `${quote}${issuer}${quote}` };
}

const said = file => (file === 'Procfile' ? 'the Procfile' : file);

// The other_issuer field of doorway_inspect, from [{ file, text, procfile, issuers }]; null when nothing names another
// issuer. An unedited helper of the same plugin version becomes this build's copy byte for byte, and an edited one
// keeps the owner's other changes.
export function otherIssuer(found, issuer = IDENTITY_ISSUER) {
  if (!found.length) return null;
  const edits = [];
  const add = e => { if (!edits.some(x => x.file === e.file && x.find === e.find)) edits.push(e); };
  // The Procfile line number of each Procfile edit: fix names a line by its number, never by its text, since a line
  // is the project's own text and could carry an instruction (edits keeps the exact find and replace).
  const lineOf = new Map();
  for (const f of found) {
    if (!f.procfile) { for (const i of f.issuers) add(editFor(f.file, f.text, i, issuer)); continue; }
    // In the Procfile, each line that sets another issuer, with only its DOORWAY_ISSUER values changed (the \b keeps
    // OLD_DOORWAY_ISSUER out). A line can be part of another one (web: … inside myweb: …, a bare assignment inside a
    // longer line, the same line twice), or become part of one once an earlier line is changed. So the per-line edits
    // are made in turn on a copy: each find must be found exactly once at its turn, and the result must be the fully
    // fixed file. When they don't fit, the Procfile gets a rule to apply by hand, with line numbers and no line text,
    // never a whole-file replacement (step 6 may have changed the Procfile since). Line ends (\r\n too) are never in a find.
    const fixLine = line => line.replace(new RegExp(ISSUER_IN_PROCFILE.source, 'g'), (m, q, v) => (v === issuer ? m : `DOORWAY_ISSUER=${q}${issuer}${q}`));
    const all = f.text.split(/\r?\n/);
    const numbers = all.map((line, k) => (issuersIn(line, { procfile: true, issuer }).length ? k + 1 : 0)).filter(Boolean);
    const lines = numbers.map(n => all[n - 1]);
    let copy = f.text;
    const fits = lines.every(line => {
      if (copy.split(line).length !== 2) return false;
      copy = copy.replace(line, () => fixLine(line));
      return true;
    }) && copy === f.text.split(/(\r?\n)/).map(fixLine).join('');
    if (fits) lines.forEach((line, k) => { const e = { file: f.file, find: line, replace: fixLine(line) }; add(e); lineOf.set(e, numbers[k]); });
    else add({ file: f.file, by_hand: true, lines: numbers });
  }
  const of = kind => {
    const files = found.filter(f => f.issuers.some(i => i.kind === kind));
    return { files: files.map(f => said(f.file)), values: [...new Set(files.flatMap(f => f.issuers.filter(i => i.kind === kind).map(i => i.value)))] };
  };
  const parts = [];
  const other = of('other'), spelled = of('spelled'), foreign = of('foreign');
  if (other.files.length) parts.push(`${joinAnd(other.files)} named another ${BRAND}'s sign-in (${joinAnd(other.values)}) as the issuer of identity notes`);
  if (spelled.files.length) parts.push(`${joinAnd(spelled.files)} wrote this ${BRAND}'s sign-in as ${joinAnd(spelled.values)}, which no identity note matches`);
  if (foreign.files.length) parts.push(`${joinAnd(foreign.files)} set DOORWAY_ISSUER to ${joinAnd(foreign.values)}, which isn't a ${BRAND} sign-in`);
  const numbered = n => (n.length === 1 ? `line ${n[0]}` : `lines ${joinAnd(n.map(String))}`);
  const step = e => (e.by_hand ? `In the Procfile, wherever a line sets DOORWAY_ISSUER to an http(s) address other than ${issuer} ` +
      `(${numbered(e.lines)} when inspected), set it to DOORWAY_ISSUER=${issuer}, keeping its quotes and everything else on the line, ` +
      'and leave a variable whose name only ends in DOORWAY_ISSUER, such as OLD_DOORWAY_ISSUER, as it is. ' +
      'Make each change by hand, with enough of the line around it to be found once; never rewrite the whole file.'
    : e.file === 'Procfile' ? `In the Procfile, on line ${lineOf.get(e)} when inspected, set DOORWAY_ISSUER=${issuer}, ` +
      'keeping its quotes and everything else on the line (edits has the exact find and replace).'
      : `In ${e.file}, replace every ${e.find} with ${e.replace}${/^['"`]/.test(e.find) ? ', quotes included' : ''}.`);
  return {
    this_issuer: issuer,
    files: found.map(f => ({ file: f.file, issuers: [...new Set(f.issuers.map(i => i.value))] })),
    edits,
    fix: `${edits.map(step).join(' ')} Change nothing else.`,
    tell_the_owner: `In this project, ${parts.join(', and ')}. This deploy sets the issuer to this ${BRAND}'s sign-in, ${issuer}.`,
  };
}

function read(file) {
  try {
    const st = fs.statSync(file);
    return st.isFile() && st.size <= MAX_BYTES ? fs.readFileSync(file, 'utf8') : null;
  } catch { return null; }
}

const byName = (a, b) => (a.name < b.name ? -1 : 1);       // the same project, the same answer

// At most MAX_FILES source files, at most 4 folders deep. { files, complete }: complete is false when the cap stopped
// it, or a folder below the root couldn't be read. Files deeper than 4 folders are counted by helperFiles.
function sourceFiles(dir) {
  const out = [];
  let complete = true;
  const walk = (d, depth) => {
    if (depth > 4) return;
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }).sort(byName); } catch { if (depth > 0) complete = false; return; }
    for (const e of entries) {
      const folder = e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.');
      const source = e.isFile() && SOURCE_EXT.has(path.extname(e.name)) && !/^\.env/i.test(e.name);   // never a .env file
      if (!folder && !source) continue;
      if (out.length >= MAX_FILES) { complete = false; return; }
      if (folder) walk(path.join(d, e.name), depth + 1);
      else out.push(path.join(d, e.name));
    }
  };
  walk(dir, 0);
  return { files: out, complete };
}

// Every file named like the identity helper, by name only, much further than sourceFiles goes, so a helper in a big
// project is still found, and a count of the source files sourceFiles didn't read (`read`, the paths it did). Links
// aren't followed; a .env file never has such a name. { files, unread, complete }: complete is false when the cap or the
// depth limit stopped it, or a folder below the root couldn't be read.
const MAX_NAME_ENTRIES = 20000, MAX_NAME_DEPTH = 10;
// A file counts as unread only when SEARCH_REST would look at it: an unread .rb or .go file is no reason to search.
const SEARCHED_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py']);
function helperFiles(dir, read = new Set(), maxEntries = MAX_NAME_ENTRIES) {
  const out = [];
  let seen = 0, unread = 0, complete = true;
  const walk = (d, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }).sort(byName); } catch { if (depth > 0) complete = false; return; }
    for (const e of entries) {
      if (++seen > maxEntries) { complete = false; return; }
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        if (depth >= MAX_NAME_DEPTH) { complete = false; continue; }
        walk(path.join(d, e.name), depth + 1);
      } else if (e.isFile()) {
        const f = path.join(d, e.name);
        if (IDENTITY_FILE.test(e.name)) out.push(f);
        if (SEARCHED_EXT.has(path.extname(e.name)) && !e.name.startsWith('.') && !read.has(f)) unread += 1;
      }
    }
  };
  walk(dir, 0);
  return { files: out, unread, complete };
}

// What doorway_inspect says when it may not have read every source file, with a search Claude can run. find prunes
// node_modules, venv, __pycache__, dist, build and every dot-named entry (.git, .venv, .next, and so any .env file), and
// runs the grep program itself, so Claude's shell (where grep may be a function) and the tests run the same search.
export const SEARCH_REST = "find . \\( -name node_modules -o -name venv -o -name __pycache__ -o -name dist -o -name build -o -name '.?*' \\) -prune " +
  "-o -type f \\( -name '*.js' -o -name '*.mjs' -o -name '*.cjs' -o -name '*.ts' -o -name '*.tsx' -o -name '*.jsx' -o -name '*.py' \\) " +
  '-exec grep -lI -e DOORWAY_ISSUER -e doorway-identity -e doorway_identity {} +';
const SEARCH_RULE = `If a file it lists names a ${BRAND} sign-in other than this_issuer as the issuer, treat that as other_issuer: ` +
  "name the change in the plan (or in the redeploy question), and only after the owner's yes change only that quoted issuer to this_issuer.";
const SEARCH_LEAD = 'doorway_inspect may not have read every source file, so it may have missed an identity helper or code that names an issuer. ';

// search: null, where the system has find (the command above, as it has always been), or the engine's own search of the
// same files (inspect-search.mjs: where the system has no find): the list of paths, never a line of content.
function searchIncomplete(issuer, search = null) {
  if (!search) return { this_issuer: issuer, next: `${SEARCH_LEAD}Search the rest with: ${SEARCH_REST} ${SEARCH_RULE}` };
  return { this_issuer: issuer, searched_by_doorway: true, files: search.files, more: search.more, ...(search.complete ? {} : { search_stopped: true }),
    next: `${SEARCH_LEAD}${BRAND} searched the rest itself: files lists the source files that name DOORWAY_ISSUER, doorway-identity or doorway_identity ` +
      '(paths only, never a line; more counts those not listed). Read those files before the plan. ' +
      `${search.complete ? '' : 'The search stopped before it saw every file, so the list may be missing some. '}${SEARCH_RULE}` };
}

// Where a quoted value that opens with `quote` in `text` closes: the index after its closing quote, or -1. In double
// quotes a backslash escapes the next character.
function closeOf(text, quote) {
  for (let i = 0; i < text.length; i++) {
    if (quote === '"' && text[i] === '\\') { i += 1; continue; }
    if (text[i] === quote) return i + 1;
  }
  return -1;
}

// Names only. A line like `export NAME=value` or `NAME="value"` gives NAME. A quoted value that doesn't close on its
// own line (a private key, a JSON document) runs on until the line that closes it, and those lines are part of the
// value, never names, even when one looks like NAME=... (finding 20). A "name" longer than 64 characters is never one.
const MAX_NAME = 64;
export function envKeyNames(dir) {
  const keys = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => /^\.env(\..+)?$/.test(f)).sort(); } catch { /* none */ }
  for (const file of files) {
    const text = read(path.join(dir, file));
    if (text === null) continue;
    let open = null;                // the quote of a value that runs on over the next lines
    for (const line of text.split(/\r?\n/)) {
      if (open) { if (closeOf(line, open) >= 0) open = null; continue; }
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*/.exec(line);
      if (!m) continue;
      const rest = line.slice(m[0].length);
      if (/^["'`]/.test(rest) && closeOf(rest.slice(1), rest[0]) < 0) open = rest[0];
      if (m[1].length > MAX_NAME || keys.some(k => k.name === m[1])) continue;
      const usable = /^[A-Z][A-Z0-9_]{0,63}$/.test(m[1]) && !REFUSED.test(m[1]);
      keys.push({ name: m[1], file, usable, ...(usable ? {} : { note: `${BRAND} can not deliver a key with this name; rename it` }) });
    }
  }
  return { envFiles: files, keys };
}

function slug(text, max) {
  return String(text).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-').slice(0, max).replace(/-+$/, '');
}

export function suggestSubdomain(name, email) {
  let base = slug(name, 22) || 'app';
  if (!/^[a-z]/.test(base)) base = 'app-' + base;
  const who = slug(String(email || '').split('@')[0], 8);
  const candidate = who ? `${base}-${who}` : base;
  if (SUBDOMAIN_RE.test(candidate)) return candidate;
  return SUBDOMAIN_RE.test(base) ? base : 'my-app';
}

// How many bytes the local data folders and files hold, counted over at most MAX_DATA_ENTRIES entries (a folder's
// size, never its contents), so a big folder can't make inspect slow. Links aren't followed.
const MAX_DATA_ENTRIES = 20000;
const GB = 1e9;
export function localDataBytes(root, names) {
  let total = 0, seen = 0;
  const walk = p => {
    if (++seen > MAX_DATA_ENTRIES) return;
    let st;
    try { st = fs.lstatSync(p); } catch { return; }
    if (st.isFile()) total += st.size;
    else if (st.isDirectory()) {
      let entries = [];
      try { entries = fs.readdirSync(p); } catch { return; }
      for (const e of entries) { if (seen > MAX_DATA_ENTRIES) return; walk(path.join(p, e)); }
    }
  };
  for (const n of names) walk(path.join(root, n.replace(/\/$/, '')));
  return total;
}

// The data disk to suggest: 20 GB, unless the local data would fill much of it (Change size: 50 or 100 GB).
export const suggestDisk = bytes => (bytes > 40 * GB ? 100 : bytes > 8 * GB ? 50 : 20);

export function humanName(text) {
  const words = String(text).replace(/^@[^/]+\//, '').replace(/[-_.]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'My app';
}

// hasFind: whether the system has a POSIX find (the layer says; Windows has none, and the engine then runs the issuer search
// itself); searchLimits: only tests change them.
export function inspectProject(dir, { email, issuer = IDENTITY_ISSUER, maxNameEntries, hasFind = PLATFORM.hasFind !== false, searchLimits } = {}) {
  const root = path.resolve(dir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`no such project folder: ${root}`);
  const pkgText = read(path.join(root, 'package.json'));
  let pkg = null;
  try { pkg = pkgText ? JSON.parse(pkgText) : null; } catch { pkg = null; }
  const has = f => fs.existsSync(path.join(root, f));
  const deps = Object.keys({ ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) });
  const pyReq = read(path.join(root, 'requirements.txt')) || read(path.join(root, 'pyproject.toml')) || '';

  let runtime = { kind: 'unknown' };
  const nodeEntry = ['server.mjs', 'server.js', 'index.mjs', 'index.js', 'app.mjs', 'app.js'].find(has);
  const pythonEntry = ['main.py', 'app.py', 'manage.py', 'server.py', 'wsgi.py', 'asgi.py'].find(has);
  if (pkg || nodeEntry) {
    const entry = nodeEntry || pkg?.main || null;
    runtime = { kind: 'node', node_engines: pkg?.engines?.node || null, start: pkg?.scripts?.start || (entry ? `node ${entry}` : null),
      build: pkg?.scripts?.build || null, entry, dependencies: deps.length, lockfile: ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'].find(has) || null };
  } else if (pythonEntry || has('requirements.txt') || has('pyproject.toml') || has('Pipfile')) {
    runtime = { kind: 'python', entry: pythonEntry || null };
  } else if (has('index.html')) {
    runtime = { kind: 'static', entry: 'index.html' };
  }

  // Python package names, lowercased with _ as -, from requirements.txt or pyproject.toml.
  const pyNames = pyReq.split(/[^A-Za-z0-9_.-]+/).map(n => n.toLowerCase().replace(/_/g, '-'));
  const uses = name => deps.includes(name) || pyNames.includes(name);
  const signs = { webhooks: WEBHOOK_PACKAGES.filter(uses).map(p => `the package ${p}`), public_api: [], public_pages: [] };
  signs.public_pages.push(...SITEMAP_PACKAGES.filter(uses).map(p => `the package ${p}`), ...SITEMAP_FILES.filter(has).map(f => `a sitemap in ${f}`));

  const { files: sources, complete: allSources } = sourceFiles(root);
  let health = false, readsPort = false, binds = 'unknown';
  const issuers = [];               // the files that name an issuer other than this one
  const lookForIssuer = (f, text) => {
    const others = issuersIn(text, { issuer });
    if (others.length) issuers.push({ file: shownPath(path.relative(root, f)), text, procfile: false, issuers: others });
  };
  for (const f of sources) {
    const text = read(f) || '';
    if (IDENTITY_FILE.test(path.basename(f)) || IDENTITY_CODE.test(text)) lookForIssuer(f, text);
    if (/['"`]\/health['"`]/.test(text)) health = true;
    if (/process\.env\.PORT|os\.environ(?:\.get)?\(?\[?['"]PORT|getenv\(['"]PORT/.test(text)) readsPort = true;
    if (/['"]0\.0\.0\.0['"]/.test(text)) binds = '0.0.0.0';
    else if (binds === 'unknown' && /['"](127\.0\.0\.1|localhost)['"]/.test(text)) binds = '127.0.0.1';
    // Only the file is named, by its base name, never the route itself: a webhook path can hold a bot's token.
    const rel = path.relative(root, f), shown = signName(path.basename(f));
    if (/webhook/i.test(rel)) signs.webhooks.push(fileSign(rel));
    else if (webhookRoute(text)) signs.webhooks.push(`a webhook route in ${shown}`);
    if (uses('stripe') && STRIPE_CHECK.test(text)) signs.webhooks.push(`Stripe's webhook check in ${shown}`);
    if (OPEN_CORS.some(re => re.test(text))) signs.public_api.push(`CORS open to every website in ${shown}`);
    if (/^sitemap\./.test(path.basename(f))) signs.public_pages.push(`a sitemap in ${shown}`);
  }
  const limits = betaLimits(signs);

  const procfileText = read(path.join(root, 'Procfile'));
  const procfileLines = procfileText === null ? [] : procfileText.split('\n')
    .map(l => /^([a-z][a-z0-9]{0,29})\s*:/.exec(l.trim())?.[1]).filter(Boolean);
  const appHost = appHostIn(procfileText);
  // Helpers the source walk didn't reach: a big project, or a helper more than 4 folders deep.
  const readSources = new Set(sources);
  const helpers = helperFiles(root, readSources, maxNameEntries);
  for (const f of helpers.files) if (!readSources.has(f)) lookForIssuer(f, read(f) || '');
  const procfileIssuers = procfileText === null ? [] : issuersIn(procfileText, { procfile: true, issuer });
  if (procfileIssuers.length) issuers.push({ file: 'Procfile', text: procfileText, procfile: true, issuers: procfileIssuers });
  const other = otherIssuer(issuers, issuer);
  const localData = fs.readdirSync(root, { withFileTypes: true })
    .filter(e => (e.isDirectory() && /^(data|db|storage|uploads|var)$/.test(e.name)) || (e.isFile() && /\.(db|sqlite3?)$/.test(e.name)))
    .map(e => e.name + (e.isDirectory() ? '/' : ''));

  const { envFiles, keys } = envKeyNames(root);
  const name = humanName(pkg?.name || path.basename(root));
  const heavy = [...deps, ...pyReq.split(/[\s=<>~!;\[\]]+/)].some(d => HEAVY.includes(d));
  return {
    ...(limits ? { beta_limits: limits } : {}),       // first, so it is said up front
    project_dir: root,
    runtime,
    procfile: { exists: procfileText !== null, lines: procfileLines, ...(appHost ? { app_host: appHost } : {}) },
    deploy_sh: { exists: has('deploy.sh') },
    ...(other ? { other_issuer: other } : {}),
    ...(allSources && helpers.complete && !helpers.unread ? {} : { issuer_search_incomplete: searchIncomplete(issuer, hasFind ? null : searchIssuerFiles(root, searchLimits ? { limits: searchLimits } : {})) }),
    health_route: health,
    reads_port_env: readsPort,
    binds,
    env_files: envFiles,
    keys,
    local_data: localData,
    suggestion: { name, subdomain: suggestSubdomain(name, email), size: heavy ? 'medium' : 'small',
      disk_gb: suggestDisk(localDataBytes(root, localData)) },
  };
}
