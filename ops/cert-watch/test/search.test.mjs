import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oneEditSpellings, countFirstSeen } from '../src/search.mjs';
import { withinOneEdit } from '../src/match.mjs';

test('oneEditSpellings: every spelling is one edit away, and the common ones are there', () => {
  const s = oneEditSpellings('vaipakam');
  assert.ok(s.length > 600 && s.length < 700, `${s.length} spellings`);
  for (const w of s) assert.ok(withinOneEdit(w, 'vaipakam'), w);
  for (const w of ['vaipakam', 'vaipakan', 'viapakam', 'vaipakm', 'vaipakaam', 'vai-pakam']) assert.ok(s.includes(w), w);
  assert.ok(!s.some((w) => w.startsWith('-') || w.endsWith('-')));
});

test('countFirstSeen keeps the first sighting of each domain within the window', () => {
  const ctx = { confusables: new Map(), psl: { suffixLength: (l) => (l.length ? 1 : 0) }, ownDomains: ['vaipakam.com'] };
  const rows = [
    { name_value: 'vaipakam-x.io\nwww.vaipakam-x.io', entry_timestamp: '2026-12-01T10:00:00' },
    { name_value: 'vaipakam-x.io', entry_timestamp: '2026-11-20T10:00:00' },
    { name_value: 'vaipakan.org', not_before: '2026-12-02T00:00:00' },
    { name_value: 'vaipakam.com\nexample.org', entry_timestamp: '2026-12-02T00:00:00' },
    { name_value: 'vaipakam-old.io', entry_timestamp: '2026-01-01T00:00:00' },
  ];
  const { domains, perDay, untimed } = countFirstSeen(rows, ctx, Date.parse('2026-10-01T00:00:00Z'));
  assert.deepEqual([...domains.keys()].sort(), ['vaipakam-x.io']);
  assert.deepEqual(perDay, { '2026-11-20': 1 });
  assert.deepEqual(untimed, ['vaipakan.org'], 'a validity date is never taken as the logging time');
});
