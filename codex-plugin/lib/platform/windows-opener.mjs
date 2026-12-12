// cli-plugin/plugin/lib/platform/windows-opener.mjs
// The one browser opener for Windows and for WSL (piece WIN1b): Windows PowerShell with one fixed command, as an
// argument array, no shell, no window. win32.mjs gives it PowerShell's Windows path, linux.mjs (WSL) the same
// program on WSL's mount of the Windows disk.
//
// The command is a .NET call, [System.Diagnostics.Process]::Start('<address>'). It hands the address to Windows as
// the cmdlet Start-Process does, but it needs no PowerShell module, so PowerShell looks nothing up in PSModulePath
// to run it. try and catch make the status say what happened: 0 when Windows took the address, 1 when it did not.
//
// The address as it may stand between PowerShell's single quotes: https:// (or http://127.0.0.1:<port>, the tests'
// backend), then only letters, digits and . - _ ~ / ? & = % : #. A quote, a space, a $, a back-tick or a ; could end
// the string or run something, so an address with one is never handed over (the engine's own never has one) and
// the engine tells the owner the address instead. Not cmd /c start: cmd reads % and & in an address.
//
// PowerShell gets the engine's whole environment here (no env option), on purpose. A browser that is not running yet
// is started by this PowerShell process and keeps its environment for as long as it runs, and so does every program
// the owner later opens from that browser: with the sign-in store's small fixed environment the owner's browser
// would live without the owner's PATH and folders. Nothing secret goes to this program: its one argument is the
// approval page's address.
//
// Measured on GitHub's Windows Server 2025 machine on November 20, 2026 (test/windows-real.test.mjs has the probe):
// the opener as it is here ended with status 0 after 0.2 seconds, and a browser that was not running (Edge) asked
// for the page, with the ? and the & of its address, 5.2 seconds after the start. With a small fixed environment the
// .NET call ended with status 0 after 0.2 to 1.3 seconds and the page was asked for too. The cmdlet took 0.6 to
// 1.9 seconds with the whole environment; with a small fixed one it was not done after 25 seconds.

import { spawn } from 'node:child_process';

export const SAFE_ADDRESS = /^(?:https:\/\/|http:\/\/127\.0\.0\.1:)[A-Za-z0-9._~/?&=%:#-]+$/;
export const ADDRESS_REFUSED = 'the address has a character the Windows browser opener does not take';
export const OPEN_WAIT_MS = 15000;
export const openerCommand = url => `try { [void][System.Diagnostics.Process]::Start('${url}'); exit 0 } catch { exit 1 }`;
export const openerArgs = url => ['-NoProfile', '-NonInteractive', '-Command', openerCommand(url)];
export const safeAddress = url => typeof url === 'string' && url.length <= 4096 && SAFE_ADDRESS.test(url);

// Status 0 is "opened", any other status or no such program is a failure. PowerShell ends as soon as Windows has
// taken the address; one still running after waitMs counts as opened, and it is never stopped from here (a
// time limit that stops it could close what it opened). The timer is what keeps the program waiting for the answer,
// so it is not unref'd.
//
// Set apart from the engine (detached) only where the engine is a Linux process, in WSL, as xdg-open is. On Windows
// itself it must not be: a detached PowerShell there ends with status 0 and what it was told to start never runs.
// Measured twice on a real Windows machine (test/windows-real.test.mjs's probe, November 20, 2026): the opener
// started detached said "opened" after 0.2 seconds and no browser came; a detached PowerShell with a harmless
// program in place of the address ended with status 0 and the program had not run. Not detached, the same command
// opened the page. Nothing is lost by it: PowerShell is gone within a second, and the browser is Windows' own child
// of that PowerShell, not the engine's.
export const DETACHED = process.platform !== 'win32';
export function windowsOpener(powershell, { waitMs = OPEN_WAIT_MS, detached = DETACHED } = {}) {
  return url => new Promise((resolve, reject) => {
    if (!safeAddress(url)) { reject(new Error(ADDRESS_REFUSED)); return; }
    let child, timer, settled = false;
    const settle = e => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (e) reject(e); else resolve();
    };
    try { child = spawn(powershell, openerArgs(url), { stdio: 'ignore', detached, windowsHide: true }); } catch (e) { settle(e); return; }
    child.unref();
    child.on('error', settle);
    child.on('exit', (code, signal) => settle(code === 0 ? null : new Error(`the opener ended with ${signal || `status ${code}`}`)));
    timer = setTimeout(() => settle(null), waitMs);
  });
}
