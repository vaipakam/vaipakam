// Tests for contracts/script/check-basket-steps.mjs (#4537), and the check
// itself on the committed map and ledger.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REFUSAL, entriesOf, problems } from '../../../contracts/script/check-basket-steps.mjs';

const ok = { testExists: () => true, gated: () => true };

test('the map gives each entry once, without its selector', () => {
  const map = { raisers: { [REFUSAL]: ['B.g(0x00000002)', 'A.f(0x00000001)', 'A.f(0x00000003)'] } };
  assert.deepEqual(entriesOf(map), ['A.f', 'B.g']);
  assert.throws(() => entriesOf({ raisers: {} }), /no entry raises/);
});

test('an entry with no row and a row with no entry both fail', () => {
  const out = problems(['A.f'], { 'A.old': { class: 'basket' } }, ok);
  assert.equal(out.length, 2);
  assert.match(out[0], /A\.f can refuse a basket and has no row/);
  assert.match(out[1], /A\.old has a row but can no longer refuse/);
});

test('each class carries what it needs', () => {
  const one = (row, env = ok) => problems(['A.f'], { 'A.f': row }, env).length;
  assert.equal(one({ class: 'carried', test: 'T.t.sol::test_x' }), 0);
  assert.equal(one({ class: 'carried', test: 'T.t.sol::test_x' }, { ...ok, testExists: () => false }), 1);
  assert.equal(one({ class: 'carried' }), 1);
  assert.equal(one({ class: 'refused' }), 1);
  assert.equal(one({ class: 'refused', why: 'x' }), 0);
  assert.equal(one({ class: 'n/a' }), 1);
  assert.equal(one({ class: 'pending' }), 1);
  assert.equal(one({ class: 'internal' }), 0);
  assert.equal(one({ class: 'internal' }, { ...ok, gated: () => false }), 1);
  assert.equal(one({ class: 'whatever' }), 1);
});

test('the committed ledger decides every entry in the committed map', () => {
  const script = fileURLToPath(new URL('../../../contracts/script/check-basket-steps.mjs', import.meta.url));
  execFileSync(process.execPath, [script], { stdio: 'pipe' });
});
