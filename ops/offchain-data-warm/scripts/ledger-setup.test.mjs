import assert from 'node:assert/strict';
import { test } from 'node:test';

import { datedKeyName, isKeyOf, needsNewKey } from './lib/ledger-setup.mjs';

const BASE = 'vaipakam-backup-watcher-ledger';

test('a new key carries the moment it was made, in a name B2 accepts', () => {
  const name = datedKeyName(BASE, new Date('2026-12-23T11:05:42Z'));
  assert.equal(name, `${BASE}-20261223-110542`);
  assert.match(name, /^[A-Za-z0-9-]{1,100}$/);
  assert.ok(isKeyOf(BASE, name));
});

test('the undated name counts, another key with the same start does not', () => {
  assert.ok(isKeyOf(BASE, BASE));
  assert.ok(!isKeyOf(BASE, `${BASE}-staging`));
  assert.ok(!isKeyOf(BASE, 'vaipakam-backup-watcher-archive-read'));
});

test('a new key is made unless the environment holds both secrets of a key that exists', () => {
  const stored = { idStored: true, secretStored: true, existing: [{}], forced: false };
  assert.equal(needsNewKey(stored), false);
  assert.equal(needsNewKey({ ...stored, idStored: false }), true);
  assert.equal(needsNewKey({ ...stored, secretStored: false }), true);
  assert.equal(needsNewKey({ ...stored, existing: [] }), true);
  assert.equal(needsNewKey({ ...stored, forced: true }), true);
});
