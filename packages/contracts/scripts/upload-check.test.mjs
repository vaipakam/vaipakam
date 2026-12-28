import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { checkPaths, collectSecrets } from '../../../contracts/script/upload-check.mjs';

const SCRIPT = fileURLToPath(new URL('../../../contracts/script/upload-check.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'upload-check-'));
after(() => rmSync(root, { recursive: true, force: true }));

// Made up for this test.
const TOKEN = 'Q7f_xK2m-9ZpLw4Tn8RbVc3H';
const URL_ = `https://base-sepolia.example-rpc.test/v2/${TOKEN}`;
const KEY = `0x${'5aF3c0D1'.repeat(8)}`;
const VALUES = [
  ['BASE_SEPOLIA_RPC_URL', URL_],
  ['ADMIN_PRIVATE_KEY', KEY],
];

let n = 0;
function folder(files) {
  const dir = join(root, String(n++));
  mkdirSync(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}
const check = (files) => checkPaths([folder(files)], VALUES).problems;
const run = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });

test('clean files pass, and look-alikes are not hits', () => {
  assert.deepEqual(check({ 'a.log': 'rpc ${BASE_SEPOLIA_RPC_URL}\n', 'b.json': '{"host":"base-sepolia.example-rpc.test"}' }), []);
});

test("a network's name in the address is not its key; a key beside it, or in place of it, is", () => {
  const at = (part) => [['ARB_SEPOLIA_RPC_URL', `https://lb.example.test/${part}`]];
  const said = (part, text) => checkPaths([folder({ 'a.mjs': text })], at(part)).problems.length;
  const url = 'https://arbitrum-sepolia.gateway.example.test';
  assert.equal(said(`arbitrum-sepolia/${TOKEN}`, url), 0);
  assert.equal(said(`arbitrum-sepolia/${TOKEN}`, `${url} ${TOKEN}`), 1);
  assert.equal(said(`arbitrum-sepolia/${TOKEN}`, at(`arbitrum-sepolia/${TOKEN}`)[0][1]), 1);
  assert.equal(said('arbitrum-sepolia-k3y', 'project arbitrum-sepolia-k3y'), 1);
});

for (const [form, text] of [
  ['as written', `error: ${URL_} timed out`],
  ['only the key part', `401 for project ${TOKEN}`],
  ['URL-encoded', `?to=${encodeURIComponent(URL_)}`],
  ['JSON-escaped', URL_.replaceAll('/', '\\/')],
  ['in hex', Buffer.from(URL_).toString('hex').toUpperCase()],
  ['a private key', KEY],
  ['a private key without its prefix, in lower case', KEY.slice(2).toLowerCase()],
  ['a private key in base64', Buffer.from(KEY.slice(2), 'hex').toString('base64')],
  ['a private key as raw bytes', Buffer.concat([Buffer.from('x'), Buffer.from(KEY.slice(2), 'hex')])],
])
  test(`finds a secret: ${form}`, () => {
    const p = check({ 'x.log': text });
    assert.equal(p.length, 1, p.join('\n'));
    assert.match(p[0], /x\.log holds (BASE_SEPOLIA_RPC_URL|ADMIN_PRIVATE_KEY)/);
  });

test('finds a value with a quote or a backslash after JSON escaped it, with or without "/" escaped', () => {
  const odd = [['BASE_SEPOLIA_RPC_URL', 'Qw"7f_x\\K2m/9ZpLw4Tn8']];
  const json = JSON.stringify({ v: odd[0][1] });
  for (const text of [json, json.replaceAll('/', '\\/')]) assert.equal(checkPaths([folder({ 'x.log': text })], odd).problems.length, 1, text);
});

test('finds base64 wherever the value starts and ends in the encoded text', () => {
  for (const before of ['', 'a', 'ab', 'abc'])
    for (const behind of ['', 'z', 'zy', 'zyx'])
      for (const alphabet of ['base64', 'base64url']) {
        const text = Buffer.from(before + URL_ + behind).toString(alphabet);
        assert.equal(check({ 'x.log': `Basic ${text}` }).length, 1, `${before}|${behind}|${alphabet}`);
      }
});

test('looks into a gzip file and refuses an archive it cannot read', () => {
  assert.match(check({ 'x.gz': gzipSync(`rpc ${URL_}`) })[0], /holds BASE_SEPOLIA_RPC_URL/);
  assert.deepEqual(check({ 'x.gz': gzipSync('clean') }), []);
  assert.match(check({ 'x.zip': Buffer.from([0x50, 0x4b, 3, 4, 0, 0]) })[0], /zip archive/);
  assert.match(check({ 'x.gz': Buffer.from([0x1f, 0x8b, 1, 2]) })[0], /not readable/);
});

test('refuses a link, and a secret in a file name without repeating it', () => {
  const dir = folder({ [`log-${TOKEN}.txt`]: 'x' });
  symlinkSync('/etc/hostname', join(dir, 'link'));
  const p = checkPaths([dir], VALUES).problems.join('\n');
  assert.match(p, /symbolic link/);
  assert.match(p, /a name in given path 1 holds BASE_SEPOLIA_RPC_URL/);
  assert.ok(!p.includes(TOKEN));
});

test('a secret in a given path itself, a file or a folder, is never repeated', () => {
  const dir = folder({ [`${TOKEN}.txt`]: 'x', ok: 'x' });
  const inside = join(dir, `run-${TOKEN}`);
  mkdirSync(inside);
  writeFileSync(join(inside, 'a.log'), 'clean');
  for (const given of [join(dir, `${TOKEN}.txt`), inside]) {
    const r = run([join(dir, 'ok'), given], { BASE_SEPOLIA_RPC_URL: URL_ });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /a name in given path 2 holds BASE_SEPOLIA_RPC_URL/);
    assert.ok(!(r.stdout + r.stderr).includes(TOKEN));
  }
});

test('which names count as secrets', () => {
  const r = collectSecrets(
    { BASE_SEPOLIA_RPC_URL: URL_, ADMIN_PRIVATE_KEY: `0x${'0'.repeat(64)}`, SOME_TOKEN: 'short', ADMIN_ADDRESS: `0x${'1'.repeat(40)}`, B2_BUCKET_NAME: 'a-listed-secret-value' },
    { listed: [{ pattern: 'B2_*' }], need: ['MISSING_RPC_URL'] },
  );
  assert.deepEqual(r.values.map(([k]) => k), ['B2_BUCKET_NAME', 'BASE_SEPOLIA_RPC_URL']);
  assert.match(r.problems.join('\n'), /MISSING_RPC_URL is not set/);
  assert.match(r.problems.join('\n'), /SOME_TOKEN is too short/);
});

test('the command: clean, refused without the value, nothing to search for', () => {
  const clean = folder({ 'a.log': 'fine' });
  const bad = folder({ 'a.log': URL_ });
  const env = { BASE_SEPOLIA_RPC_URL: URL_ };
  assert.equal(run([clean], env).status, 0);
  const r = run([bad], env);
  assert.equal(r.status, 1);
  assert.ok(!(r.stdout + r.stderr).includes(TOKEN));
  assert.equal(run([clean]).status, 2);
  // A job that is given no secret says so; one that is there anyway still counts.
  assert.equal(run(['--no-secret-here', clean]).status, 0);
  assert.equal(run(['--no-secret-here', bad], env).status, 1);
  assert.equal(run(['--no-secret-here', '--need', 'SEPOLIA_RPC_URL', clean]).status, 1);
  assert.equal(run([], env).status, 2);
  assert.equal(run([folder({})], env).status, 2);
  assert.equal(run([join(root, 'absent')], env).status, 1);
  assert.equal(run(['--need', 'SEPOLIA_RPC_URL', clean], env).status, 1);
});
