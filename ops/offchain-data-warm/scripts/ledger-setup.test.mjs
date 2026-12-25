import assert from 'node:assert/strict';
import { test } from 'node:test';

import { datedKeyName, isKeyOf, needsNewKey, pairChanged, secretLines } from './lib/ledger-setup.mjs';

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

test('a failed store clears the pair only when part of it was replaced', () => {
  const names = ['A_ID', 'A_KEY'];
  const before = secretLines('A_ID\t2026-10-28T12:00:00Z\nA_KEY\t2026-10-28T12:00:01Z\nOTHER\t2026-10-01T00:00:00Z\n');
  assert.equal(pairChanged(names, before, before), false);
  const idReplaced = secretLines('A_ID\t2026-12-23T11:00:00Z\nA_KEY\t2026-10-28T12:00:01Z\n');
  assert.equal(pairChanged(names, before, idReplaced), true);
  assert.equal(pairChanged(names, new Map(), new Map()), false);
  assert.equal(pairChanged(names, new Map(), secretLines('A_ID\t2026-12-23T11:00:00Z')), true);
});
