// A live result is informational. There is no client decision to wait for.
// Limit links to an exact app in this build and the owner's dashboard.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { APPS_DOMAINS, DASHBOARD_URL, DISPLAY_NAME, SUBDOMAIN_RE, appUrl } from './constants.mjs';

export function launchDetails(app, kind) {
  if (!['create', 'update'].includes(kind) || app.status !== 'ready' ||
      typeof app.app_id !== 'string' || !/^app_[0-9a-f]{20}$/.test(app.app_id) ||
      typeof app.subdomain !== 'string' || !SUBDOMAIN_RE.test(app.subdomain) ||
      !APPS_DOMAINS.some(d => app.url === appUrl(app.subdomain, d)) ||
      !['private', 'google_signup'].includes(app.visibility)) return null;
  const privateApp = app.visibility === 'private';
  const name = typeof app.name === 'string' && /^[\p{L}\p{M}\p{N} '&.,+_-]{1,100}$/u.test(app.name)
    ? app.name.trim() : '';
  return {
    heading: kind === 'create' ? '🎉 ' + (name || 'Your app') + ' is live!'
      : '🎉 Your update' + (name ? ' to ' + name : '') + ' is live!',
    message: privateApp ? (kind === 'create' ? 'Your app is private. Invite someone to try it!' : 'Only you and the people you invite can open it.')
      : app.signup_suspended ? 'Public signup is paused. Only invited users can open the app.' : 'Anyone with a Google account can sign up.',
    app_url: app.url,
    action_label: privateApp ? 'Invite users' : 'Manage access',
    action_url: DASHBOARD_URL + '#' + app.app_id + (privateApp ? '/invite' : ''),
  };
}

// Serve a single static success card. No sign-in data, scripts from the project,
// app contents or tokens. The chat links work even if a browser can't open.
export function showLaunch(details, openUrl, timeout = 30_000) {
  if (typeof openUrl !== 'function') return;
  try {
    const path = '/launch/' + randomBytes(32).toString('hex');
    const nonce = randomBytes(24).toString('base64');
    const html = page(details, nonce);
    let host, done = false;
    const server = createServer({ maxHeaderSize: 8192 }, (req, res) => {
      if (done || req.method !== 'GET' || req.url !== path || req.headers.host !== host ||
          req.headersDistinct.host?.length !== 1) return res.writeHead(404, { Connection: 'close' }).end();
      done = true;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; " +
          "style-src 'nonce-" + nonce + "'; script-src 'nonce-" + nonce + "'",
        'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Opener-Policy': 'same-origin', Connection: 'close' });
      res.end(html, stop);
    });
    function stop() {
      done = true;
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
    }
    const timer = setTimeout(stop, timeout);
    timer.unref();
    server.unref();
    server.on('error', stop);
    server.listen(0, '127.0.0.1', () => {
      if (done) return stop();
      host = '127.0.0.1:' + server.address().port;
      Promise.resolve().then(() => openUrl('http://' + host + path)).catch(stop);
    });
    return stop;
  } catch { /* A missing browser or asset cannot turn a healthy deployment into a failure. */ }
}

function escape(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

// All markup apart from the approved brand SVG is static or HTML-escaped text.
function page(details, nonce) {
  const mascot = readFileSync(new URL('./tuck-05.svg', import.meta.url), 'utf8');
  const title = escape(details.heading.replace(/^🎉 /u, ''));
  const host = escape(new URL(details.app_url).hostname);
  const icon = d => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" ' +
    'stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>';
  const copy = icon('M9 9h11v12H9z M15 5V3H4v12h1');
  const invite = icon('M15 20v-1a6 6 0 0 0-12 0v1 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M16 10h6 M19 7v6');
  const manage = icon('M12 2 4 5v6q0 7 8 11 8-4 8-11V5z M9 11l2 2 4-4');
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · ${escape(DISPLAY_NAME)}</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;--bg:#eef2ff;--card:#fff;--ink:#08235a;--muted:#515e78;--line:#dbe1ef;
--well:#f5f7fd;--accent:#194adc;--glow:#d6e1ff;--hint:#536593;--ring:#4f80ff}
@media(prefers-color-scheme:dark){:root{--bg:#0c1123;--card:#161e34;--ink:#f3f6ff;--muted:#c0c9e0;
--line:#39445e;--well:#10182c;--accent:#3765ee;--glow:#243873;--hint:#a4b2d1;--ring:#9ebeff}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100svh;padding:clamp(16px,5vw,56px) 16px;
display:grid;place-items:center;color:var(--ink);font:16px/1.5 system-ui,sans-serif;
background:radial-gradient(ellipse at 50% 36%,var(--glow),transparent 72%),var(--bg)}
main{width:min(100%,486px);min-width:0;padding:32px clamp(22px,6vw,40px) 28px;text-align:center;
border-radius:30px;border:1px solid var(--line);background:var(--card);box-shadow:0 25px 80px #10245a15,0 4px 12px #10245a05}
.art{position:relative;display:grid;place-items:center;height:124px;max-width:300px;margin:auto}
.art>svg{width:129px;height:auto;filter:drop-shadow(0 6px 0 #658afb1f)}
.art i{position:absolute;width:7px;height:14px;border-radius:3px;color:#fe8e98;background:currentColor;
transform:rotate(24deg);top:16%;left:17%}
.art i:nth-of-type(2){top:42%;left:6%;color:#f3b531;transform:rotate(-46deg)}
.art i:nth-of-type(3){top:72%;left:20%;color:#7090ff;transform:rotate(42deg)}
.art i:nth-of-type(4){top:11%;left:79%;color:#7090ff;transform:rotate(-26deg)}
.art i:nth-of-type(5){top:61%;left:91%;color:#fe8e98;transform:rotate(56deg)}
.art i:nth-of-type(6){top:78%;left:76%;color:#f3b531;transform:rotate(-25deg)}
.art i:nth-of-type(7),.art i:nth-of-type(8){height:7px;top:30%;left:91%;color:#27c69e}
.art i:nth-of-type(8){top:87%;left:7%}
@media(prefers-reduced-motion:no-preference){
.art i{animation:pop .68s cubic-bezier(.22,.8,.35,1.15) both}
.art i:nth-of-type(even){animation-delay:.08s}
@keyframes pop{from{opacity:0;scale:.3;translate:0 18px;rotate:-40deg}to{opacity:1;scale:1;translate:0 0;rotate:0deg}}}
h1{font-size:clamp(1.7rem,6.3vw,2.15rem);line-height:1.13;letter-spacing:-.045em;margin:18px 0 10px;overflow-wrap:anywhere;text-wrap:balance}
p{margin:0;color:var(--muted);font-size:.97rem;text-wrap:balance}
.address{background:var(--well);margin:26px 0 14px;border:1px solid var(--line);display:flex;align-items:center;
gap:8px;min-height:52px;padding:4px 5px 4px 16px;border-radius:14px;text-align:left}
#url{overflow-wrap:anywhere;flex:1;min-width:0;font:500 .92rem/1.5 ui-monospace,monospace;user-select:all}
button,a{font:650 .96rem/1.2 system-ui,sans-serif;display:inline-flex;justify-content:center;align-items:center;gap:8px;color:inherit;
cursor:pointer;text-decoration:none;background:none;border:0;border-radius:13px;min-height:46px}
button{font-size:.82rem;min-width:44px;color:var(--hint);border-radius:9px}
nav{display:grid;grid-template-columns:1fr 1fr;gap:10px}
a{padding:14px 8px;border:1px solid var(--line)}
a svg,button svg{width:18px;height:18px;flex:none}
.primary{background:var(--accent);color:white;border-color:transparent}
a:hover,button:hover{box-shadow:inset 0 0 0 100px #7294ff1d}
:focus-visible{outline:3px solid var(--ring);outline-offset:3px}
footer{margin-top:24px;color:var(--hint);font-size:.8rem}footer b{color:var(--ink);letter-spacing:-.02em}
@media(max-width:412px){nav{grid-template-columns:1fr}main{padding-top:19px;border-radius:23px}.art{height:108px}.art>svg{width:106px}}
</style></head>
<body><main aria-labelledby="title">
<div class="art" aria-hidden="true">${mascot}<i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
<h1 id="title">${title}</h1><p>${escape(details.message)}</p>
<div class="address"><span id="url">${host}</span><button type="button" id="copy" aria-label="Copy app link" title="Copy app link">${copy}</button></div>
<p id="feedback" role="status"></p>
<nav aria-label="Next steps">
<a href="${escape(details.app_url)}" id="open" class="primary" rel="noopener noreferrer" target="_blank">Open app ${icon('M6 18 18 6 M6 6h12v12')}</a>
<a href="${escape(details.action_url)}" id="people" rel="noopener noreferrer" target="_blank">${details.action_label === 'Invite users' ? invite : manage} ${escape(details.action_label)}</a>
</nav><footer>Hosted on <b>${escape(DISPLAY_NAME)}</b></footer>
</main>
<script nonce="${nonce}">
const button = document.querySelector('#copy'), original = button.firstElementChild;
const feedback = document.querySelector('#feedback');
let clear;
button.addEventListener('click', async () => {
  clearTimeout(clear);
  try {
    await navigator.clipboard.writeText(document.querySelector('#open').getAttribute('href'));
    button.textContent = 'Copied';
    button.setAttribute('aria-label', 'App link copied');
    feedback.textContent = '';
  } catch {
    const field = document.querySelector('#url');
    field.textContent = document.querySelector('#open').getAttribute('href');
    document.getSelection().selectAllChildren(field);
    feedback.textContent = 'Link selected. Use Copy on your device.';
  }
  clear = setTimeout(() => {
    button.replaceChildren(original);
    button.setAttribute('aria-label', 'Copy app link');
    feedback.textContent = '';
  }, 2600);
});
</script></body></html>`;
}
