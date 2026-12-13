import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchPatterns, patternMatches, countFirstSeen, searchPatternsAll } from '../src/search.mjs';
import { BRAND, withinOneEdit } from '../src/match.mjs';

/** Every spelling one edit from `w` over the letters, digits and hyphen a label may hold. */
function oneEdit(w) {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789-';
  const out = new Set();
  for (let i = 0; i <= w.length; i++) {
    if (i < w.length) out.add(w.slice(0, i) + w.slice(i + 1));
    for (const c of abc) {
      out.add(w.slice(0, i) + c + w.slice(i));
      if (i < w.length) out.add(w.slice(0, i) + c + w.slice(i + 1));
    }
    if (i < w.length - 1) out.add(w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2));
  }
  return [...out];
}

test('the patterns are few and every one-edit spelling, inside a longer name, matches one', () => {
  const p = searchPatterns();
  assert.equal(p.length, 23);
  assert.ok(p.every((x) => !x.includes('%%')));
  const spellings = oneEdit(BRAND);
  assert.ok(spellings.length > 600);
  for (const s of spellings) {
    assert.ok(withinOneEdit(s, BRAND), s);
    for (const name of [s, `${s}.com`, `www.${s}-app.io`]) assert.ok(p.some((x) => patternMatches(x, name)), name);
  }
});

test('patternMatches reads % as any run and everything else as written', () => {
  assert.ok(patternMatches('%va%pakam%', 'vaipakam.com'));
  assert.ok(patternMatches('%va%pakam%', 'vapakam.org'));
  assert.ok(!patternMatches('%va%pakam%', 'vaipakan.org'));
  assert.ok(!patternMatches('%a.b%', 'axb'), 'a dot is a dot');
});

test('searchPatternsAll retries a failing search and reports one that keeps failing, never as empty', async () => {
  let calls = 0;
  const flaky = async (url) => {
    calls++;
    if (url.includes(encodeURIComponent('%bad%'))) return { ok: false, status: 502 };
    if (calls === 1) throw new TypeError('fetch failed');
    return { ok: true, json: async () => [{ name_value: 'x' }] };
  };
  const r = await searchPatternsAll({ template: 'https://s.test/?q={q}', patterns: ['%ok%', '%bad%'], delayMs: 0, retryWaitMs: 0, fetchImpl: flaky });
  assert.equal(r.rows.length, 1, 'the first search succeeded on its second try');
  assert.deepEqual(r.failed, ['%bad%: HTTP 502']);
  assert.equal(calls, 2 + 3);
  await assert.rejects(searchPatternsAll({ template: 'https://s.test/', patterns: [] }), /\{q\}/);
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

test('searchPatternsAll stops at its time limit, keeps what it found and reports the rest as failed', async () => {
  let t = 0;
  const slow = async () => {
    t += 1000;
    return { ok: true, json: async () => [{ name_value: 'x' }] };
  };
  const r = await searchPatternsAll({ template: 'https://s.test/?q={q}', patterns: ['%a%', '%b%', '%c%'], delayMs: 0, retryWaitMs: 0, deadlineMs: 1500, clock: () => t, fetchImpl: slow });
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.failed, ['%c%: not reached before the time limit']);
});

test('a very large answer is kept whole', async () => {
  const big = Array.from({ length: 200_000 }, () => ({ name_value: 'x' }));
  const r = await searchPatternsAll({ template: 'https://s.test/?q={q}', patterns: ['%a%'], delayMs: 0, retryWaitMs: 0, fetchImpl: async () => ({ ok: true, json: async () => big }) });
  assert.deepEqual(r.failed, []);
  assert.equal(r.rows.length, 200_000);
});

test('with firstEver, an old look-alike renewed in the window is not counted as new', () => {
  const ctx = { confusables: new Map(), psl: { suffixLength: (l) => (l.length ? 1 : 0) }, ownDomains: [] };
  const rows = [
    { name_value: 'vaipakam-old.io', entry_timestamp: '2025-01-10T00:00:00' },
    { name_value: 'vaipakam-old.io', entry_timestamp: '2026-12-01T00:00:00' },
    { name_value: 'vaipakam-new.io', entry_timestamp: '2026-12-02T00:00:00' },
  ];
  const since = Date.parse('2026-11-01T00:00:00Z');
  assert.deepEqual([...countFirstSeen(rows, ctx, since, { firstEver: true }).domains.keys()], ['vaipakam-new.io']);
  assert.deepEqual([...countFirstSeen(rows, ctx, since).domains.keys()].sort(), ['vaipakam-new.io', 'vaipakam-old.io']);
});
