/** host/deploy/bot-key.mjs: a bot's account made on its machine, only the address shown. */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { keccak256 as viemKeccak } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain script with no types
import { BOTS, addressOf, createKey, keccak256, main, showAddress } from '../host/deploy/bot-key.mjs';
import { AUTO_PAUSE_KEY } from '../host/autoPauseHost';

const SCRIPT = fileURLToPath(new URL('../host/deploy/bot-key.mjs', import.meta.url));
const uid = process.getuid!();
const folder = () => mkdtempSync(join(tmpdir(), 'bot-key-'));
const opts = (dir: string) => ({ dir, uid });
const file = (dir: string) => join(dir, 'auto-pause.env');
const put = (dir: string, text: string) => writeFileSync(file(dir), text, { mode: 0o600 });
const message = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('did not throw');
};

describe('the address is the one the services sign with', () => {
  it('matches viem on the hash, at every length around a block', () => {
    for (const n of [0, 1, 40, 64, 134, 135, 136, 137, 271, 272, 300]) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 7 + n) % 256);
      expect(`0x${keccak256(bytes).toString('hex')}`, String(n)).toBe(viemKeccak(bytes));
    }
  });

  it('matches viem on the checksummed address, a key with leading zeros included', () => {
    const keys = [`0x${'0'.repeat(63)}1`, ...Array.from({ length: 50 }, () => generatePrivateKey())] as `0x${string}`[];
    for (const k of keys) expect(addressOf(k)).toBe(privateKeyToAddress(k));
  });

  it('names the variable the watcher reads', () => {
    expect(BOTS['auto-pause'].key).toBe(AUTO_PAUSE_KEY);
    expect(Object.keys(BOTS)).not.toContain('keeper');
  });
});

describe('create', () => {
  it('writes the key once, owner-only, and returns only its address', () => {
    const dir = folder();
    const shown = createKey('auto-pause', opts(dir));
    const key = parseEnv(readFileSync(file(dir), 'utf8'))[AUTO_PAUSE_KEY] as `0x${string}`;
    expect(shown).toBe(privateKeyToAddress(key));
    expect(statSync(file(dir)).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['auto-pause.env']);
    expect(showAddress('auto-pause', opts(dir))).toBe(shown);
  });

  it('fills the empty line of a template and keeps every other line', () => {
    const dir = folder();
    const template = readFileSync(join(SCRIPT, '..', 'auto-pause.env.example'), 'utf8');
    put(dir, template);
    createKey('auto-pause', opts(dir));
    const without = (t: string) => t.split('\n').filter((l) => !l.startsWith(`${AUTO_PAUSE_KEY}=`)).join('\n');
    const text = readFileSync(file(dir), 'utf8');
    expect(without(text)).toBe(without(template));
    expect(text.match(new RegExp(`^${AUTO_PAUSE_KEY}=`, 'gm'))).toHaveLength(1);
    expect(parseEnv(text).AUTO_PAUSE_ENABLED).toBe('');
  });

  it('never replaces a key, and shows the address of the one that is there', () => {
    const dir = folder();
    const key = generatePrivateKey();
    put(dir, `${AUTO_PAUSE_KEY}=${key}\n`);
    const said = message(() => createKey('auto-pause', opts(dir)));
    expect(said).toContain(privateKeyToAddress(key));
    expect(said).not.toContain(key.slice(2));
    expect(readFileSync(file(dir), 'utf8')).toBe(`${AUTO_PAUSE_KEY}=${key}\n`);
    expect(readdirSync(dir)).toEqual(['auto-pause.env']);
  });

  it('looks for a key only once no other run is at work, and leaves that run alone', () => {
    const dir = folder();
    put(dir, `${AUTO_PAUSE_KEY}=${generatePrivateKey()}\n`);
    writeFileSync(join(dir, '.auto-pause.env.new'), 'another run');
    expect(message(() => createKey('auto-pause', opts(dir)))).toMatch(/EEXIST/);
    expect(readFileSync(join(dir, '.auto-pause.env.new'), 'utf8')).toBe('another run');
  });

  it('is read back by the service parser after a line left open or unterminated', () => {
    for (const text of ['NOTE="open\n', 'NOTE=x', `export ${AUTO_PAUSE_KEY} =\nNOTE=x\n`]) {
      const dir = folder();
      put(dir, text);
      const shown = createKey('auto-pause', opts(dir));
      expect(privateKeyToAddress(parseEnv(readFileSync(file(dir), 'utf8'))[AUTO_PAUSE_KEY] as `0x${string}`)).toBe(shown);
    }
  });

  it('refuses a link, a file others can read, a shared folder and a leftover', () => {
    const linked = folder();
    symlinkSync('/dev/null', file(linked));
    expect(message(() => createKey('auto-pause', opts(linked)))).toMatch(/not a link/);

    const open = folder();
    put(open, '');
    chmodSync(file(open), 0o644);
    expect(message(() => createKey('auto-pause', opts(open)))).toMatch(/mode 600/);

    const shared = folder();
    chmodSync(shared, 0o777);
    expect(message(() => createKey('auto-pause', opts(shared)))).toMatch(/writable only by root/);
    expect(existsSync(file(shared))).toBe(false);

    const left = folder();
    writeFileSync(join(left, '.auto-pause.env.new'), 'x');
    expect(message(() => createKey('auto-pause', opts(left)))).toMatch(/EEXIST/);
    expect(existsSync(file(left))).toBe(false);
  });
});

describe('what it says', () => {
  it('never repeats a malformed key', () => {
    const dir = folder();
    put(dir, `${AUTO_PAUSE_KEY}=0xnot-a-key-1234\n`);
    expect(message(() => showAddress('auto-pause', opts(dir)))).not.toContain('1234');
    expect(message(() => addressOf(`0x${'f'.repeat(64)}`))).toBe('the key is outside the range an account key may have');
  });

  it('refuses a key the service would refuse: spaces inside the quotes', () => {
    const dir = folder();
    put(dir, `${AUTO_PAUSE_KEY}=" ${generatePrivateKey()} "\n`);
    expect(message(() => showAddress('auto-pause', opts(dir)))).toMatch(/not a 32-byte hex key/);
    expect(message(() => createKey('auto-pause', opts(dir)))).toMatch(/not a 32-byte hex key/);
  });

  it('refuses an unknown bot, an extra argument (a pasted key) and a run without sudo', () => {
    expect(message(() => main(['create', 'keeper'], 0))).toMatch(/^usage/);
    const pasted = message(() => main(['create', 'auto-pause', '0xabc123'], 0));
    expect(pasted).toMatch(/^usage/);
    expect(pasted).not.toContain('abc123');
    expect(message(() => main(['create', 'auto-pause'], 1000))).toMatch(/sudo/);
  });

  it('runs as a script', () => {
    const r = spawnSync(process.execPath, [SCRIPT, 'nothing'], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^bot-key: usage/);
  });
});
