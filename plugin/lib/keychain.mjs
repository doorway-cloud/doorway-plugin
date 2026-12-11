// cli-plugin/plugin/lib/keychain.mjs
// The CLI's sign-in lives in the macOS keychain as one generic password item
// (service KEYCHAIN_SERVICE: doorway for production). The value never appears in a process's arguments:
// it is written by `security -i`, which reads its command from standard input,
// and read back with `find-generic-password -w`, which prints it to our pipe.
//
// security(1) interactive mode splits each input line on whitespace and quotes,
// and reads at most 4096 bytes per line (SecurityTool/macOS/security.c), so the
// value is stored as base64url, which has neither, and its length is capped.

import { execFile, spawn } from 'node:child_process';
import { KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE } from './constants.mjs';
import { PROGRAMS } from './platform/darwin.mjs';    // read only when keychain() is called: see darwin.mjs

const NOT_FOUND = 44;            // errSecItemNotFound (-25300) as an exit status
const MAX_VALUE = 3500;          // well inside security's 4096-byte line limit

export function encode(credential) {
  const value = Buffer.from(JSON.stringify(credential), 'utf8').toString('base64url');
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('credential did not encode cleanly');
  if (value.length > MAX_VALUE) throw new Error('credential is too large for the keychain line limit');
  return value;
}

export function decode(value) {
  const text = String(value).trim();
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try { return JSON.parse(Buffer.from(text, 'base64url').toString('utf8')); } catch { return null; }
}

export function keychain({ bin = PROGRAMS.security, service = KEYCHAIN_SERVICE, account = KEYCHAIN_ACCOUNT } = {}) {
  return {
    async save(credential) {
      const line = `add-generic-password -U -a ${account} -s ${service} -w ${encode(credential)}\n`;
      await new Promise((resolve, reject) => {
        const child = spawn(bin, ['-q', '-i'], { stdio: ['pipe', 'ignore', 'pipe'] });
        let err = '';
        child.stderr.on('data', d => { err += d; });
        child.on('error', reject);
        child.on('close', code => code === 0 ? resolve() : reject(new Error(`keychain write failed (security exited ${code}): ${err.trim().slice(0, 200)}`)));
        // A program that exits before reading its input makes this write fail (EPIPE). How the program ended decides
        // the result, on 'close' above, so the stream's own error is not one.
        child.stdin.on('error', () => {});
        child.stdin.end(line);
      });
    },
    async load() {
      return new Promise((resolve, reject) => {
        execFile(bin, ['find-generic-password', '-a', account, '-s', service, '-w'], { timeout: 15000 }, (error, stdout) => {
          if (!error) return resolve(decode(stdout));
          if (error.code === NOT_FOUND) return resolve(null);
          reject(new Error(`keychain read failed (security exited ${error.code})`));
        });
      });
    },
    async remove() {
      return new Promise((resolve, reject) => {
        execFile(bin, ['delete-generic-password', '-a', account, '-s', service], { timeout: 15000 }, error => {
          if (!error || error.code === NOT_FOUND) return resolve();
          reject(new Error(`keychain delete failed (security exited ${error.code})`));
        });
      });
    },
  };
}
