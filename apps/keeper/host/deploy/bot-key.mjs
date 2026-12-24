#!/usr/bin/env node
/**
 * Create a bot's account ON the machine that uses it, and show its address.
 *
 *   sudo node bot-key.mjs create auto-pause    make the key, write it to the
 *                                              bot's env file, print the address
 *   sudo node bot-key.mjs address auto-pause   print the address of the key
 *                                              already in the env file
 *
 * The key is never printed, never an argument and never leaves the machine;
 * only the address is shown, so the address given to the deploy is by
 * construction the one the machine signs with. `create` never replaces a key.
 * It arms nothing and starts nothing.
 *
 * One file with no dependencies: it runs before a build that carries it is
 * installed, on the machine's own Node 22.
 */
import { createECDH } from 'node:crypto';
import { chmodSync, closeSync, constants, fchownSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

/** The bots whose accounts live in an env file of their own. The keeper's is not here. */
export const BOTS = {
  'auto-pause': { file: 'auto-pause.env', key: 'AUTO_PAUSE_PRIVATE_KEY' },
  'safety-relayer': { file: 'safety-relayer.env', key: 'SAFETY_RELAYER_PRIVATE_KEY' },
};

// ── keccak-256 (Node's OpenSSL has only the NIST SHA-3 padding) ───────────
const MASK = (1n << 64n) - 1n;
const rotl = (x, n) => (n === 0n ? x : ((x << n) | (x >> (64n - n))) & MASK);

/** The 24 round constants and the rotation of each lane, from the Keccak definition. */
const ROUND = (() => {
  const out = [];
  let r = 1;
  for (let i = 0; i < 24; i++) {
    let c = 0n;
    for (let j = 0; j < 7; j++) {
      if (r & 1) c |= 1n << BigInt((1 << j) - 1);
      r = r & 0x80 ? ((r << 1) ^ 0x171) & 0xff : r << 1;
    }
    out.push(c);
  }
  return out;
})();
const ROTATION = (() => {
  const out = new Array(25).fill(0n);
  let [x, y] = [1, 0];
  for (let t = 0; t < 24; t++) {
    out[x + 5 * y] = BigInt((((t + 1) * (t + 2)) / 2) % 64);
    [x, y] = [y, (2 * x + 3 * y) % 5];
  }
  return out;
})();

function permute(a) {
  for (const rc of ROUND) {
    const c = [0, 1, 2, 3, 4].map((x) => a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20]);
    for (let i = 0; i < 25; i++) a[i] ^= c[((i % 5) + 4) % 5] ^ rotl(c[((i % 5) + 1) % 5], 1n);
    const b = new Array(25);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(a[x + 5 * y], ROTATION[x + 5 * y]);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) a[x + 5 * y] = b[x + 5 * y] ^ (~b[((x + 1) % 5) + 5 * y] & MASK & b[((x + 2) % 5) + 5 * y]);
    a[0] ^= rc;
  }
}

/** keccak-256 of `bytes`, as Ethereum uses it. */
export function keccak256(bytes) {
  const rate = 136;
  const padded = Buffer.alloc((Math.floor(bytes.length / rate) + 1) * rate);
  Buffer.from(bytes).copy(padded);
  padded[bytes.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const a = new Array(25).fill(0n);
  for (let at = 0; at < padded.length; at += rate) {
    for (let i = 0; i < rate / 8; i++) a[i] ^= padded.readBigUInt64LE(at + i * 8);
    permute(a);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(a[i], i * 8);
  return out;
}

/** The checksummed address of a `0x` + 64 hex key. */
export function addressOf(key) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('the key is not a 32-byte hex key (0x and 64 hex digits)');
  const curve = createECDH('secp256k1');
  try {
    curve.setPrivateKey(key.slice(2), 'hex');
  } catch {
    // The library's own message is dropped, so nothing about the key is shown.
    throw new Error('the key is outside the range an account key may have');
  }
  const hex = keccak256(curve.getPublicKey().subarray(1)).subarray(12).toString('hex');
  const sum = keccak256(Buffer.from(hex, 'ascii')).toString('hex');
  return `0x${[...hex].map((ch, i) => (parseInt(sum[i], 16) >= 8 ? ch.toUpperCase() : ch)).join('')}`;
}

/** A fresh key, from the system's random source. */
function newKey() {
  const curve = createECDH('secp256k1');
  curve.generateKeys();
  // The library drops leading zero bytes.
  return `0x${curve.getPrivateKey('hex').padStart(64, '0')}`;
}

/** The env file's text, or null when there is none. Refuses a file others could read or swap. */
function readEnvFile(path, uid) {
  let st;
  try {
    st = lstatSync(path);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  if (!st.isFile()) throw new Error(`${path} must be a regular file, not a link; fix it by hand`);
  if (st.uid !== uid || (st.mode & 0o077) !== 0) throw new Error(`${path} must be root's and mode 600; fix it by hand`);
  return readFileSync(path, 'utf8');
}

/** The key exactly as the service itself would read it (`node --env-file` uses
 *  the same parser), so a value the service refuses is refused here too. */
const keyIn = (text, name) => parseEnv(text)[name] ?? '';

export function showAddress(bot, { dir = '/etc/vaipakam', uid = 0 } = {}) {
  const { file, key } = BOTS[bot];
  const path = join(dir, file);
  const text = readEnvFile(path, uid);
  const held = text === null ? '' : keyIn(text, key);
  if (!held) throw new Error(`${path} holds no ${key} yet`);
  return addressOf(held);
}

export function createKey(bot, { dir = '/etc/vaipakam', uid = 0 } = {}) {
  const { file, key } = BOTS[bot];
  const path = join(dir, file);
  const folder = lstatSync(dir);
  if (!folder.isDirectory() || folder.uid !== uid || (folder.mode & 0o022) !== 0) {
    throw new Error(`${dir} must be root's own folder and writable only by root; fix it by hand`);
  }
  // The new file is also the lock: taken before the settings are read, so two
  // runs can never both find no key. An existing path, a link included, is
  // refused, never followed.
  const tmp = join(dir, `.${file}.new`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    try {
      const text = readEnvFile(path, uid) ?? '';
      if (keyIn(text, key)) throw new Error(`${path} already holds a ${key}; nothing was changed. Its address: ${showAddress(bot, { dir, uid })}`);
      const line = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=.*(?:\\n|$)`, 'gm');
      const rest = text.replace(line, '');
      const fresh = newKey();
      const next = `${rest}${rest && !rest.endsWith('\n') ? '\n' : ''}${key}=${fresh}\n`;
      // What the service would read must be this key, whatever else the file holds.
      if (keyIn(next, key) !== fresh) throw new Error(`${path} would not be read as holding the new key; nothing was changed`);
      fchownSync(fd, uid, process.getgid());
      writeFileSync(fd, next);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  // Read back from the file, so the address shown is the stored key's.
  return showAddress(bot, { dir, uid });
}

export function main(argv, uid = process.getuid()) {
  const [action, bot, ...extra] = argv;
  if (!['create', 'address'].includes(action) || !Object.hasOwn(BOTS, bot ?? '') || extra.length) {
    throw new Error(`usage: sudo node bot-key.mjs create|address ${Object.keys(BOTS).join('|')}`);
  }
  if (uid !== 0) throw new Error('run it with sudo: the settings folder is root\'s');
  return action === 'create' ? createKey(bot) : showAddress(bot);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (e) {
    console.error(`bot-key: ${e.message}`);
    process.exit(1);
  }
}
