// One local plan review for Codex and clients without native forms. Nothing in this module creates an app.
// The browser receives only public plan fields. Choices posted back are indices, never prices or project paths.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { DISPLAY_NAME } from './constants.mjs';

const failure = reason => ({ decision: 'failed', reason });

function view(plan) {
  const { kind, name, description, folder, visibility, changes, warnings } = plan;
  const url = new URL(plan.url);
  if (url.protocol !== 'https:' || url.href !== url.origin + '/' || !['create', 'update'].includes(kind)) return null;
  const base = { brand: DISPLAY_NAME, kind, name, description, folder, visibility, suspended: Boolean(plan.suspended), changes, warnings,
    addresses: [url.hostname], options: [], today: '' };
  if (kind === 'update') return base;

  const dot = url.hostname.indexOf('.');
  const domain = url.hostname.slice(dot + 1);
  if (dot < 1 || !plan.domains.includes(domain)) return null;
  const addresses = [url.hostname, ...plan.domains.filter(d => d !== domain).map(d => url.hostname.slice(0, dot + 1) + d)];
  const options = plan.options.filter(o => o.monthly && o.memory_gib && o.disk_gb && o.size)
    .map(({ size, disk_gb, memory_gib, monthly }) => ({ size, disk_gb, memory_gib, monthly }));
  const selected = options.findIndex(o => o.size === plan.size && o.disk_gb === plan.disk_gb && o.monthly === plan.monthly);
  if (selected < 0) return null;
  return { ...base, addresses, options, selected, today: plan.today };
}

function decision(data, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body).sort().join(',');
  if (keys === 'decision' && (body.decision === 'change' || body.decision === 'cancel')) return { decision: body.decision };
  if (data.kind === 'update') return keys === 'decision' && body.decision === 'approve' ? { decision: 'approve' } : null;
  if (keys !== 'address,decision,option' || !Number.isInteger(body.option) || !Number.isInteger(body.address)) return null;
  const host = data.addresses[body.address], choice = data.options[body.option];
  if (!host || !choice) return null;
  // Only the original address was inspected. An alternative always requires a new review.
  if (body.decision !== (body.address === 0 ? 'approve' : 'change')) return null;
  return { decision: body.decision, size: choice.size, disk_gb: choice.disk_gb, apps_domain: host.slice(host.indexOf('.') + 1) };
}

export async function reviewWindow(plan, { openUrl, signal, timeoutMs = 300_000 } = {}) {
  if (signal?.aborted) return failure('interrupted');
  if (typeof openUrl !== 'function') return failure('browser_unavailable');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return failure('timed_out');
  let data;
  try { data = view(plan); } catch { return failure('invalid_plan'); }
  if (!data) return failure('invalid_plan');
  const path = '/review/' + randomBytes(32).toString('hex');
  const csrf = randomBytes(32).toString('hex');
  const expires = Date.now() + timeoutMs;
  return new Promise(resolve => {
    let host, done = false;
    const server = createServer({ maxHeaderSize: 8192 }, (req, res) => {
      const sent = status => res.writeHead(status, { 'Cache-Control': 'no-store', Connection: 'close' }).end();
      if (done || req.headers.host !== host || req.url !== path || req.headersDistinct.host?.length !== 1) return sent(404);
      if (req.method === 'GET') {
        const nonce = randomBytes(24).toString('base64');
        const csp = "default-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'; " +
          "connect-src 'self'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'";
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close',
          'Content-Security-Policy': csp, 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer', 'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Resource-Policy': 'same-origin' });
        res.end(page(data, nonce, csrf, expires));
        return;
      }
      if (req.method !== 'POST' || req.headers.origin !== 'http://' + host || req.headers['x-review-token'] !== csrf ||
          req.headers['content-type'] !== 'application/json' || req.headersDistinct['content-type']?.length !== 1) return sent(403);
      if (req.headers['transfer-encoding'] || !(Number(req.headers['content-length']) <= 512)) return sent(413);
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; });
      req.on('error', () => res.destroy());
      req.on('end', () => {
        if (done || signal?.aborted || Date.now() >= expires) return sent(410);
        let answer;
        try { answer = decision(data, JSON.parse(body)); } catch { /* malformed */ }
        if (!answer) return sent(400);
        sent(204);
        finish(answer);
      });
    });
    const stop = () => finish(failure('interrupted'));
    const unavailable = () => finish(failure('browser_unavailable'));
    function finish(answer) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      server.close();
      server.closeAllConnections();
      resolve(answer);
    }
    const timer = setTimeout(() => finish(failure('timed_out')), timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    server.on('error', unavailable);
    server.listen(0, '127.0.0.1', () => {
      if (done) return server.close();
      host = '127.0.0.1:' + server.address().port;
      // The path is private to this browser. Never propagate opener errors (they can include the URL).
      Promise.resolve().then(() => openUrl('http://' + host + path)).catch(unavailable);
    });
  });
}

// Served as a static, nonce-protected script. No app-provided value is interpreted as markup or code.
function reviewPage() {
  const byId = id => document.getElementById(id);
  const { data, csrf, expires } = JSON.parse(byId('review-data').textContent);
  const address = byId('address'), size = byId('size'), disk = byId('disk');
  const isNew = data.kind === 'create';
  let selection = isNew ? { option: data.selected, address: 0 } : {};
  let finished = false;
  const text = (id, value) => { byId(id).textContent = value; };
  const show = screen => {
    for (const el of document.querySelectorAll('section')) el.hidden = el.id !== screen;
    byId(screen).querySelector('h1').focus();
  };
  const bullets = (id, entries) => {
    byId(id).hidden = !entries?.length;
    for (const line of entries || []) {
      const item = document.createElement('li');
      item.textContent = line;
      byId(id).append(item);
    }
  };
  const summary = option => option.size[0].toUpperCase() + option.size.slice(1) + ' VM · ' + option.memory_gib + ' GB memory';
  const estimate = option => 'Estimated ' + option.monthly + '/month plus traffic after beta';
  const draft = () => data.options.find(o => o.size === size.value && o.disk_gb === Number(disk.value));
  function quote() {
    const option = draft();
    byId('apply').disabled = !option;
    text('estimate', option ? estimate(option) : 'Price unavailable');
    text('apply', address.selectedIndex === 0 ? 'Review updated plan' : 'Check new address');
    byId('new-address').hidden = address.selectedIndex === 0;
  }
  function listDisks() {
    const preferred = disk.value;
    disk.replaceChildren();
    for (const o of data.options.filter(o => o.size === size.value)) disk.add(new Option(o.disk_gb + ' GB', o.disk_gb));
    if ([...disk.options].some(o => o.value === preferred)) disk.value = preferred;
    quote();
  }
  function render() {
    text('host', data.addresses[0]);
    if (isNew) {
      const option = data.options[selection.option];
      text('server', summary(option) + ' · ' + option.disk_gb + ' GB storage');
      text('price', data.today);
      text('after', estimate(option));
    }
    show('review');
  }
  function complete(title, message) {
    text('result-title', title);
    text('result', message);
    byId('clock').hidden = true;
    show('receipt');
  }
  function tick() {
    const time = Math.ceil((expires - Date.now()) / 1000);
    if (time <= 0 && !finished) {
      finished = true;
      clearInterval(timer);
      complete('Review expired', 'Nothing was approved. Return to the chat to request a fresh review.');
    } else if (time > 0) text('clock', 'Expires in ' + Math.floor(time / 60) + ':' + String(time % 60).padStart(2, '0'));
  }
  async function submit(answer) {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    complete('Sending your decision…', 'Keep this window open for a moment.');
    try {
      const response = await fetch(location.pathname, { method: 'POST', cache: 'no-store', keepalive: true,
        headers: { 'Content-Type': 'application/json', 'X-Review-Token': csrf }, body: JSON.stringify(answer) });
      if (response.status !== 204) throw new Error();
      if (answer.decision === 'approve') complete('Approval received', 'Return to your chat. It will confirm the plan and show deployment progress.');
      else if (answer.decision === 'change') complete('Plan not approved', 'Return to the chat to review your changes.');
      else complete('Deployment canceled', 'You can close this tab.');
    } catch { complete('Couldn’t confirm your decision', 'Return to the chat to check the status before trying again.'); }
  }
  text('brand', data.brand);
  text('heading', (isNew ? 'Deploy ' : 'Update ') + data.name + '?');
  text('project', data.description || data.name);
  text('folder', data.folder);
  text('access', data.visibility !== 'public' ? 'Private · Invite only'
    : data.suspended ? 'Public · New signups suspended' : 'Public · Anyone with a Google account');
  text('host-label', isNew ? 'Proposed address' : 'Current address');
  text('approve', isNew ? 'Approve & deploy' : 'Approve update');
  text('status', isNew ? 'Nothing has been deployed yet.' : 'Your existing app, access and server plan are unchanged.');
  bullets('changes', data.changes.length ? data.changes : ['Deploy the current code without editing project files.']);
  bullets('warnings', data.warnings);
  byId('charges').hidden = byId('resources').hidden = !isNew;
  if (isNew) {
    for (const host of data.addresses) address.add(new Option(host));
    const sizes = new Set();
    for (const option of data.options) if (!sizes.has(option.size)) {
      size.add(new Option(summary(option), option.size));
      sizes.add(option.size);
    }
    address.onchange = disk.onchange = quote;
    size.onchange = listDisks;
  }
  byId('change').onclick = () => {
    if (!isNew) return submit({ decision: 'change' });
    address.selectedIndex = 0;
    size.value = data.options[selection.option].size;
    listDisks();
    disk.value = data.options[selection.option].disk_gb;
    quote();
    show('edit');
  };
  byId('apply').onclick = () => {
    const option = data.options.indexOf(draft());
    if (option < 0) return;
    if (address.selectedIndex !== 0) return submit({ decision: 'change', option, address: address.selectedIndex });
    selection = { option, address: 0 };
    render();
  };
  byId('custom').onclick = () => submit({ decision: 'change' });
  byId('back').onclick = render;
  byId('cancel').onclick = () => submit({ decision: 'cancel' });
  byId('approve').onclick = () => submit({ decision: 'approve', ...selection });
  window.addEventListener('pagehide', () => { if (!finished) submit({ decision: 'cancel' }); });
  const timer = setInterval(tick, 1000);
  render();
  tick();
}

function page(data, nonce, csrf, expires) {
  const payload = JSON.stringify({ data, csrf, expires }).replaceAll('<', '\\u003c');
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Review deployment</title>
<style nonce="${nonce}">
:root{font:15px/1.45 system-ui,sans-serif;color-scheme:light dark;
--base:light-dark(#f5f6fa,#14161a);--paper:light-dark(#fff,#21242b);--ink:light-dark(#1e2028,#f7f8fa);
--muted:light-dark(#606672,#b7bdca);--line:light-dark(#e4e6ee,#41454d);--badge:light-dark(#825200,#ffcf77);
--tint:light-dark(#fff3d8,#413216);--selected:light-dark(#424fa8,#a4bdff);color:var(--ink);background:var(--base)}
*{box-sizing:border-box}[hidden]{display:none!important}body{padding:clamp(10px,4vw,48px);margin:0}main{background:var(--paper);border:1px solid var(--line);
max-width:570px;margin:auto;border-radius:20px;box-shadow:0 7px 30px #1416370a;overflow-wrap:anywhere}
header,footer{display:flex;align-items:center;gap:9px;flex-wrap:wrap;padding:16px 22px}
header{justify-content:space-between;border-bottom:1px solid var(--line);font-weight:600}
#clock{font-variant-numeric:tabular-nums;color:var(--muted);font-size:13px;font-weight:400}
article{padding:24px}h1{font-size:24px;line-height:1.25;letter-spacing:-.6px;margin:12px 0 4px;font-weight:600;outline:none}
h2{font-size:14px;margin:16px 0 0;font-weight:600}
small{display:block;font-size:14px;color:var(--muted)}
.badge{display:inline-block;font-weight:500;color:var(--badge);background:var(--tint);border-radius:24px;padding:5px 11px;font-size:13px}
dl{margin:16px 0}dl div{display:grid;grid-template-columns:135px minmax(0,1fr);gap:10px;padding:7px 0}
dt{color:var(--muted);font-size:14px}dd{margin:0;unicode-bidi:plaintext}
#charges,#estimate{padding:12px 15px;background:var(--base);border-radius:12px;margin:12px 0}#price{font-weight:600;font-size:17px}
ul{padding:0 0 0 18px;margin:6px 0 0;color:var(--muted);font-size:14px}
#warnings,#new-address{color:var(--badge);margin-top:12px}
footer{border-top:1px solid var(--line);justify-content:flex-end}
button,select{background:var(--paper);color:var(--ink);border:1px solid var(--line);border-radius:11px;padding:10px 15px;
font:500 14px/1.5 system-ui,sans-serif;cursor:pointer;min-height:44px}
button:hover{box-shadow:inset 0 0 0 100px #78809420}
button:focus-visible,select:focus-visible{outline:2px solid var(--selected);outline-offset:3px}
.primary{background:var(--ink);color:var(--paper);border-color:var(--ink)}
.link{border-color:transparent;color:var(--muted);margin-right:auto;padding-left:3px}
label{display:block;margin-top:18px;color:var(--muted);font-size:14px}
select{display:block;width:100%;font-weight:400;font-size:16px;margin-top:6px}
@media(max-width:500px){article,header,footer{padding:16px}dl div{grid-template-columns:1fr;gap:2px}
footer{display:grid;grid-template-columns:1fr 1.4fr}button{padding:10px 6px}button.primary{grid-column:1/-1}}
</style></head>
<body><main>
<header><span id="brand"></span><span id="clock"></span></header>
<section id="review" hidden>
<article><span class="badge">Waiting for your approval</span>
<h1 tabindex="-1" id="heading"></h1><small id="status"></small>
<dl>
<div><dt>Project</dt><dd id="project"></dd></div>
<div><dt>Folder</dt><dd id="folder"></dd></div>
<div><dt id="host-label"></dt><dd id="host"></dd></div>
<div><dt>Access</dt><dd id="access"></dd></div>
<div id="resources"><dt>Server</dt><dd id="server"></dd></div>
</dl>
<div id="charges"><div id="price"></div><small id="after"></small></div>
<h2>Planned changes</h2><ul id="changes"></ul><ul id="warnings"></ul>
</article>
<footer><button id="cancel" class="link">Cancel</button><button id="change">Change plan</button>
<button class="primary" id="approve"></button></footer>
</section>
<section id="edit" hidden><article>
<h1 tabindex="-1">Change the plan</h1><small>You’ll review the changes before approving.</small>
<label>Proposed address<select id="address"></select></label>
<small id="new-address" hidden>Return to the chat to check this address and review the new plan.</small>
<label>Server<select id="size"></select></label><label>Storage<select id="disk"></select></label>
<div id="estimate" aria-live="polite"></div>
<button class="link" id="custom">Request other changes in chat</button>
</article>
<footer><button id="back">Back</button><button id="apply" class="primary">Review updated plan</button></footer>
</section>
<section id="receipt" hidden aria-live="polite"><article>
<h1 id="result-title" tabindex="-1"></h1><div id="result"></div>
</article></section>
<noscript>Turn on JavaScript to review this plan. No action has been taken.</noscript>
</main>
<script nonce="${nonce}" type="application/json" id="review-data">${payload}</script>
<script nonce="${nonce}">(${reviewPage.toString()})();</script></body></html>`;
}
