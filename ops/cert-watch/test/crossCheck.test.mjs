import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findMissed, runCrossCheck } from '../src/crossCheck.mjs';
import { emptyState } from '../src/state.mjs';

const ctx = { confusables: new Map(), psl: { suffixLength: (l) => (l.length ? 1 : 0) }, ownDomains: ['vaipakam.com'] };
const H = 3_600_000;
const now = Date.parse('2026-12-13T12:00:00Z');
const at = (ms) => new Date(ms).toISOString();

function stateStarted(ms) {
  const s = emptyState();
  s.startedAt = at(ms);
  return s;
}

test('findMissed: a matching certificate the watch never reported, old enough and after the start', () => {
  const state = stateStarted(now - 5 * 24 * H);
  state.seen['vaipakam-seen.io'] = { firstAt: at(now - 10 * H) };
  const rows = [
    { name_value: 'vaipakam-missed.io', entry_timestamp: at(now - 10 * H) },
    { name_value: 'vaipakam-seen.io', entry_timestamp: at(now - 10 * H) },
    { name_value: 'vaipakam-fresh.io', entry_timestamp: at(now - 1 * H) },
    { name_value: 'vaipakam-old.io', entry_timestamp: at(now - 3 * 24 * H) },
    { name_value: 'example.org\nvaipakam.com', entry_timestamp: at(now - 10 * H) },
  ];
  const { missed } = findMissed(rows, ctx, state, { now, lagMs: 2 * H });
  assert.deepEqual(missed.map((m) => m.domain), ['vaipakam-missed.io']);
});

test('findMissed never dates a row by its validity: a row with no logging time is untimed', () => {
  const state = stateStarted(now - 5 * 24 * H);
  const rows = [{ name_value: 'vaipakam-nodate.io', not_before: at(now - 10 * H) }];
  const { missed, untimed } = findMissed(rows, ctx, state, { now, lagMs: 2 * H });
  assert.deepEqual(missed, []);
  assert.deepEqual(untimed, ['vaipakam-nodate.io']);
});

test('findMissed ignores certificates logged before the watch started', () => {
  const state = stateStarted(now - 5 * H);
  const rows = [{ name_value: 'vaipakam-before.io', entry_timestamp: at(now - 10 * H) }];
  assert.deepEqual(findMissed(rows, ctx, state, { now, lagMs: 2 * H }), { missed: [], untimed: [] });
});

test('runCrossCheck tells the ops chat once per miss and when searches fail', async () => {
  const state = stateStarted(now - 5 * 24 * H);
  const sent = [];
  const fetchImpl = async (url) =>
    url.includes(encodeURIComponent('%vaipakam%'))
      ? new Response(JSON.stringify([{ name_value: 'vaipakam-missed.io', entry_timestamp: at(now - 10 * H) }]))
      : url.includes(encodeURIComponent('%vaipakan%'))
        ? new Response('down', { status: 503 })
        : new Response('[]');
  const deps = { state, ctx, send: async (s) => sent.push(s), log: () => {}, now: () => now, template: 'https://search.example/?q={q}', lagMs: 2 * H, fetchImpl, delayMs: 0 };
  await runCrossCheck(deps);
  assert.equal(sent.filter((s) => s.includes('MISSED a look-alike: vaipakam-missed.io')).length, 1);
  assert.equal(sent.filter((s) => s.includes('cross-check incomplete: 1 of')).length, 1);
  assert.ok(state.seen['vaipakam-missed.io']);
  assert.equal(state.crossCheck.missed, 1);
  sent.length = 0;
  await runCrossCheck(deps);
  assert.equal(sent.filter((s) => s.includes('MISSED')).length, 0, 'a miss is told once');
});
