import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPass, STALE_AFTER_MS, LIST_STALE_AFTER_MS } from '../src/watch.mjs';
import { emptyState } from '../src/state.mjs';

const psl = { suffixLength: (l) => (l.length ? 1 : 0) };
const ctx = { confusables: new Map(), psl, ownDomains: ['vaipakam.com'] };

/** A log whose entries are given as lists of names; certificates are faked by the reader stub below. */
function fakeLog(id, names, { size = names.length, fail = false } = {}) {
  return {
    log: { id, description: `log ${id}`, kind: 'rfc6962', url: `https://${id}/` },
    client: {
      async head() {
        if (fail) throw new Error('unreachable');
        return size;
      },
      async entries(start, s) {
        const end = Math.min(s, start + 2);
        const entries = [];
        for (let i = start; i < end; i++) entries.push({ index: i, timestamp: 0, kind: i % 2 ? 'precert' : 'x509', der: names[i], tbs: false });
        return { entries, skipped: [], next: end };
      },
    },
  };
}

// The watch reads certificates through x509.readCertificate; the fake logs
// hand it real DER built by a tiny encoder so the whole path runs.
import { readFileSync } from 'node:fs';
import { readCertificate } from '../src/x509.mjs';
const fixture = Buffer.from(readFileSync(new URL('./fixtures/selfsigned.der.b64', import.meta.url), 'utf8').trim(), 'base64');

function deps(logs, state, t, extra = {}) {
  const sent = [];
  const journal = [];
  return {
    sent,
    journal,
    d: {
      logs: logs.map((l) => l.log),
      clientFor: (log) => logs.find((l) => l.log.id === log.id).client,
      state,
      ctx,
      armed: true,
      send: async (s) => sent.push(s),
      log: (s) => journal.push(s),
      now: () => t.now,
      ...extra,
    },
  };
}

test('a new log starts at its current size; later entries are matched once per domain across logs', async () => {
  // The fixture names vaipakam-login.example and v-a-ipakam.example: two
  // registrable domains that both match.
  const a = fakeLog('a', [fixture, fixture, fixture, fixture], { size: 2 });
  const b = fakeLog('b', [fixture, fixture], { size: 0 });
  const state = emptyState();
  state.lists.refreshedAt = new Date(0).toISOString();
  const t = { now: 1000 };
  const { d, sent } = deps([a, b], state, t);
  await runPass(d);
  assert.equal(state.logs.a.pos, 2, 'no backfill');
  assert.equal(sent.filter((s) => s.startsWith('Look-alike')).length, 0);

  a.client.head = async () => 4;
  b.client.head = async () => 2;
  await runPass(d);
  const findings = sent.filter((s) => s.startsWith('Look-alike'));
  assert.equal(findings.length, 2, 'two domains, each once, though named by four entries in two logs');
  assert.ok(findings.some((s) => s.includes('vaipakam-login.example')));
  assert.ok(findings.every((s) => s.includes('Log entry: https://')));
  const day = Object.values(state.days)[0];
  assert.equal(day.findings, 2);
  assert.equal(day.repeats, 6);
  assert.equal(day.entries, 4);
});

test('silent mode sends no finding, only writes it to the journal', async () => {
  const a = fakeLog('a', [fixture], { size: 0 });
  const state = emptyState();
  state.lists.refreshedAt = new Date(0).toISOString();
  const t = { now: 1000 };
  const { d, sent, journal } = deps([a], state, t, { armed: false });
  await runPass(d);
  a.client.head = async () => 1;
  await runPass(d);
  assert.equal(sent.length, 0);
  assert.ok(journal.some((s) => s.startsWith('[cert-watch] silent finding')));
  assert.equal(Object.values(state.days)[0].findings, 2);
});

test('a log not read up to date for 2 hours is reported once, and its recovery', async () => {
  const a = fakeLog('a', [], { size: 0 });
  const state = emptyState();
  state.lists.refreshedAt = new Date(0).toISOString();
  const t = { now: 0 };
  const { d, sent } = deps([a], state, t);
  await runPass(d);
  a.client.head = async () => {
    throw new Error('down');
  };
  t.now = STALE_AFTER_MS - 1;
  await runPass(d);
  assert.equal(sent.length, 0);
  t.now = STALE_AFTER_MS + 1;
  await runPass(d);
  await runPass(d);
  assert.equal(sent.filter((s) => s.includes('has not been read up to date')).length, 1);
  assert.match(sent[0], /last error: Error: down/);
  a.client.head = async () => 0;
  await runPass(d);
  assert.ok(sent.at(-1).includes('read up to date again'));
});

test('a log never readable is reported 2 hours after it was added', async () => {
  const a = fakeLog('a', [], { fail: true });
  const state = emptyState();
  state.lists.refreshedAt = new Date(0).toISOString();
  const t = { now: 0 };
  const { d, sent } = deps([a], state, t);
  await runPass(d);
  t.now = STALE_AFTER_MS + 1;
  await runPass(d);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /since it was added/);
});

test('lists not refreshed for a day are reported, at most once a day', async () => {
  const state = emptyState();
  state.lists.refreshedAt = new Date(0).toISOString();
  const t = { now: LIST_STALE_AFTER_MS + 1 };
  const { d, sent } = deps([], state, t);
  await runPass(d);
  await runPass(d);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /last refreshed/);
  t.now += LIST_STALE_AFTER_MS + 1;
  await runPass(d);
  assert.equal(sent.length, 2);
});

test('a log that left the list with no address recorded is reported and forgotten', async () => {
  const state = emptyState();
  state.lists.refreshedAt = new Date(0).toISOString();
  state.logs.gone = { pos: 5, firstSeenAt: new Date(0).toISOString(), caughtUpAt: null };
  const t = { now: 10 };
  const { d, sent } = deps([], state, t);
  await runPass(d);
  assert.equal(state.logs.gone, undefined);
  assert.ok(sent.some((s) => s.includes('could not be read to its end')));
  assert.ok(readCertificate(fixture).names.length);
});

test('an alert lists a bounded number of names, each cut to 100 characters, and says how many more', async () => {
  const { namesLine, NAMES_IN_ALERT } = await import('../src/watch.mjs');
  const many = Array.from({ length: NAMES_IN_ALERT + 40 }, (_, i) => `n${i}-${'q'.repeat(150)}.example`);
  const line = namesLine(many);
  assert.ok(line.startsWith(`Names (${many.length}): `));
  assert.ok(line.endsWith(', and 40 more (all in the journal)'));
  assert.ok(line.length < 3000, 'well inside one chat message');
  assert.equal(namesLine(['a.example', 'b.example']), 'Names (2): a.example, b.example');
});

test('a slow log stops at its time budget and goes on next pass', async () => {
  const a = fakeLog('a', [fixture, fixture, fixture, fixture, fixture, fixture], { size: 0 });
  const state = emptyState();
  state.lists.refreshedAt = new Date(0).toISOString();
  const t = { now: 1000 };
  const { d } = deps([a], state, t, { maxMsPerLog: 100 });
  await runPass(d);
  assert.equal(state.logs.a.pos, 0);
  const firstCaughtUp = state.logs.a.caughtUpAt;
  a.client.head = async () => 6;
  const batches = a.client.entries;
  a.client.entries = async (start, s) => {
    t.now += 60; // each batch is slow
    return batches(start, s);
  };
  await runPass(d);
  assert.equal(state.logs.a.pos, 4, 'two batches of two fit in the budget, then the pass ends');
  assert.equal(state.logs.a.caughtUpAt, firstCaughtUp, 'not caught up this pass');
  await runPass(d);
  assert.equal(state.logs.a.pos, 6, 'goes on from its position');
  assert.notEqual(state.logs.a.caughtUpAt, firstCaughtUp);
});

test('a stop ends the pass after the batch in hand, and no further log is started', async () => {
  const a = fakeLog('a', [fixture, fixture, fixture, fixture, fixture, fixture], { size: 0 });
  const b = fakeLog('b', [fixture, fixture], { size: 0 });
  const state = emptyState();
  state.lists.refreshedAt = new Date(0).toISOString();
  const t = { now: 1000 };
  let stop = false;
  const { d } = deps([a, b], state, t, { concurrency: 1, stopping: () => stop });
  await runPass(d);
  a.client.head = async () => 6;
  b.client.head = async () => 2;
  const batches = a.client.entries;
  a.client.entries = async (start, s) => {
    stop = true; // the stop arrives while this batch is being read
    return batches(start, s);
  };
  await runPass(d);
  assert.equal(state.logs.a.pos, 2, 'the batch in hand is kept, no further batch is read');
  assert.equal(state.logs.b.pos, 0, 'the next log is not started');
  stop = false;
  a.client.entries = batches;
  await runPass(d);
  assert.equal(state.logs.a.pos, 6, 'goes on from its position after the restart');
  assert.equal(state.logs.b.pos, 2);
});

test('a log that leaves the list is read to its end before it is forgotten', async () => {
  const a = fakeLog('a', [fixture, fixture, fixture, fixture], { size: 0 });
  const state = emptyState();
  state.lists.refreshedAt = new Date(0).toISOString();
  const t = { now: 1000 };
  const { d, sent } = deps([a], state, t);
  await runPass(d);
  a.client.head = async () => 4; // took two more entries, then left the list
  d.logs = [];
  d.maxEntriesPerLog = 256;
  await runPass(d);
  assert.equal(state.logs.a, undefined, 'read to its end, then dropped');
  assert.ok(sent.some((s) => s.startsWith('Look-alike')), 'what it had taken was examined');
});

test('a retired log that cannot be read to its end is reported after the drain time, then dropped', async () => {
  const { RETIRED_DRAIN_MS } = await import('../src/watch.mjs');
  const a = fakeLog('a', [fixture, fixture], { size: 0 });
  const state = emptyState();
  state.lists.refreshedAt = new Date(0).toISOString();
  const t = { now: 1000 };
  const { d, sent } = deps([a], state, t);
  await runPass(d);
  a.client.head = async () => {
    throw new Error('gone');
  };
  d.logs = [];
  await runPass(d);
  assert.ok(state.logs.a, 'kept while it may still be read');
  t.now += RETIRED_DRAIN_MS + 1;
  state.lists.refreshedAt = new Date(t.now).toISOString();
  await runPass(d);
  assert.equal(state.logs.a, undefined);
  assert.ok(sent.some((s) => s.includes('could not be read to its end')));
});
