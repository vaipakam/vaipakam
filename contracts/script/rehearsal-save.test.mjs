// rehearsal-save.test.mjs — the save of a rehearsal run (#5225, part 3).
// Run: node --test contracts/script/rehearsal-save.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { open, seal, stateGzip } from './rehearsal-save.mjs';

/** A sealed run folder, removed when the test ends. */
function run(t) {
  const root = mkdtempSync(join(tmpdir(), 'rh-save-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const d of ['save', 'logs', 'base']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'plan.txt'), 'chains base\n');
  writeFileSync(join(root, 'base/addresses.json'), '{}');
  writeFileSync(join(root, 'logs/anvil-base.log'), 'node');
  writeFileSync(join(root, 'save/base.state.gz'), 'state');
  symlinkSync('plan.txt', join(root, 'link'));
  return { root, digest: seal(root, { unitsDone: 3 }) };
}

test('a sealed run opens, by its digest and without one', (t) => {
  const { root, digest } = run(t);
  assert.equal(digest, createHash('sha256').update(readFileSync(join(root, 'save/save.json'))).digest('hex'));
  assert.equal(open(root), digest);
  assert.equal(open(root, digest), digest);
  assert.equal(JSON.parse(readFileSync(join(root, 'save/save.json'), 'utf8')).unitsDone, 3);
});

test('another save than the one asked for is refused', (t) => {
  const { root } = run(t);
  assert.throws(() => open(root, 'a'.repeat(64)), /not the save asked for/);
  assert.throws(() => open(root, ''), /not the save asked for/);
});

test('a changed, lost, added or redirected file is refused by name', (t) => {
  for (const [spoil, why] of [
    [(r) => writeFileSync(join(r, 'base/addresses.json'), '{"a":1}'), /changed: base\/addresses\.json/],
    [(r) => writeFileSync(join(r, 'save/base.state.gz'), 'other'), /changed: save\/base\.state\.gz/],
    [(r) => unlinkSync(join(r, 'plan.txt')), /missing: plan\.txt/],
    [(r) => writeFileSync(join(r, 'logs/new.log'), ''), /added: logs\/new\.log/],
    [(r) => { unlinkSync(join(r, 'link')); symlinkSync('/etc/hosts', join(r, 'link')); }, /changed: link/],
  ]) {
    const { root } = run(t);
    spoil(root);
    assert.throws(() => open(root), why);
  }
});

test("a stopping node's own log does not spoil the save", (t) => {
  const { root, digest } = run(t);
  writeFileSync(join(root, 'logs/anvil-base.log'), 'node stopped');
  assert.equal(open(root), digest);
});

test('a folder with no save, and a file of another kind or version, are refused', (t) => {
  const { root } = run(t);
  const file = join(root, 'save/save.json');
  const save = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...save, version: 2 }));
  assert.throws(() => open(root), /version 2/);
  writeFileSync(file, JSON.stringify({ ...save, kind: 'x' }));
  assert.throws(() => open(root), /kind x/);
  unlinkSync(file);
  assert.throws(() => open(root), /no save in this run folder/);
});

test("a node's state answer becomes the gzip in it, and anything else is refused", () => {
  const gz = (o) => `"0x${gzipSync(JSON.stringify(o)).toString('hex')}"\n`;
  const state = { accounts: { a: 1 }, block: { number: 1 } };
  assert.deepEqual(JSON.parse(gunzipSync(stateGzip(gz(state)))), state);
  assert.throws(() => stateGzip('{"error":"x"}'), /did not answer with a state/);
  assert.throws(() => stateGzip('"0x"'), /did not answer with a state/);
  assert.throws(() => stateGzip(gz({ accounts: {} })), /no accounts or no block/);
});
