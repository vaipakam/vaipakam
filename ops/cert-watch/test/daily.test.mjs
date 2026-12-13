import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDaily, alertBatches, emptyState, normalSerial, TEST_NAME, stateKey, sealState, openState } from '../src/daily.mjs';
import { matchName } from '../src/match.mjs';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-13T06:00:00Z');
const cfg = { ownDomains: ['vaipakam.com'], probeHost: 'vaipakam.com', narrow: false };
const lists = async () => ({ confusables: new Map(), psl: { suffixLength: (l) => (l.length ? 1 : 0) } });
const OWN = { name_value: 'vaipakam.com', entry_timestamp: '2026-11-01T00:00:00', serial_number: '0a1b2c' };
const probeOk = async () => ({ serial: '0A:1B:2C', validFromMs: Date.parse('2026-11-01T00:00:00Z') });
const rowsSearch = (rows) => async () => ({ rows, failed: [], searches: 23 });
const chat = (ok = true) => {
  const sent = [];
  const fn = async (t) => (sent.push(t), ok);
  fn.sent = sent;
  return fn;
};
const look = (name, ms) => ({ name_value: name, entry_timestamp: new Date(ms).toISOString(), serial_number: 'ff' });

/** Whether an alert text lists `domain` as one of its findings (each finding is a "- <domain> (...)" line). */
const listsDomain = (text, domain) => text.split('\n').some((l) => l.split(' ')[1] === domain && l.startsWith('- '));

function run(over) {
  return runDaily({ cfg, state: emptyState(), now: NOW, lists, search: rowsSearch([OWN]), probeCert: probeOk, send: chat(), armed: true, ...over });
}

test('the first run says no earlier state was found; a later one does not', async () => {
  const first = await run({ state: null });
  assert.deepEqual(first.problems.map((p) => p.key), ['state']);
  assert.ok(first.complete);
  const second = await run({ state: first.state, now: NOW + DAY });
  assert.deepEqual(second.problems, []);
});

test('armed: a new look-alike is sent once, and a send the chat refused is reported and sent again next run', async () => {
  const rows = [OWN, look('vaipakam-help.io', NOW - 3600_000)];
  const down = chat(false);
  const a = await run({ search: rowsSearch(rows), send: down });
  assert.deepEqual(a.problems.map((p) => p.key), ['delivery']);
  assert.equal(down.sent.length, 1);
  assert.ok(listsDomain(down.sent[0], 'vaipakam-help.io'));
  const up = chat(true);
  const b = await run({ state: a.state, now: NOW + 3600_000, search: rowsSearch(rows), send: up });
  assert.deepEqual(b.problems, []);
  assert.equal(up.sent.length, 1);
  assert.equal(b.counts.told, 1);
  const again = chat(true);
  const c = await run({ state: b.state, now: NOW + 2 * 3600_000, search: rowsSearch(rows), send: again });
  assert.equal(again.sent.length, 0, 'told once only');
  assert.equal(c.counts.new, 0);
});

test('silent: a look-alike is recorded, never sent, so arming does not replay it', async () => {
  const c = chat();
  const r = await run({ search: rowsSearch([OWN, look('vaipakan.org', NOW - 3600_000)]), send: c, armed: false });
  assert.equal(c.sent.length, 0);
  assert.equal(r.counts.new, 1);
  assert.ok(r.state.seen['vaipakan.org']);
});

test('no problem text names a look-alike domain; the log and issue are public', async () => {
  const rows = [OWN, look('vaipakam-help.io', NOW - 3600_000)];
  const r = await run({ state: null, search: async () => ({ rows, failed: ['%x%: HTTP 500'], searches: 23 }), send: chat(false) });
  assert.ok(r.problems.length >= 2);
  for (const p of r.problems) assert.ok(!/vaipakam-help/.test(p.text), p.text);
});

test('a failed search makes the run incomplete; the day is then reported blind once, by date', async () => {
  const d1 = await run({ search: async () => ({ rows: [OWN], failed: ['%a%: HTTP 503'], searches: 23 }) });
  assert.deepEqual(d1.problems.map((p) => p.key), ['search']);
  assert.equal(d1.complete, false);
  assert.equal(d1.state.lastCompleteMs, null);
  const d2 = await run({ state: d1.state, now: NOW + DAY });
  assert.deepEqual(d2.problems.map((p) => p.key), ['blind:2026-12-13']);
  assert.match(d2.problems[0].text, /2026-12-13/);
  const d3 = await run({ state: d2.state, now: NOW + 2 * DAY });
  assert.deepEqual(d3.problems, [], 'a blind day is told once');
});

test('a run after a gap searches back to the last complete run, not only two days', async () => {
  const d1 = await run({});
  const later = NOW + 5 * DAY;
  const c = chat();
  const r = await run({ state: d1.state, now: later, search: rowsSearch([OWN, look('vaipakam-pay.io', NOW + DAY)]), send: c });
  assert.equal(c.sent.length, 1, 'a look-alike logged during the gap is still told');
  assert.deepEqual(r.problems.map((p) => p.key), ['blind:2026-12-14+2026-12-15+2026-12-16+2026-12-17']);
  assert.match(r.problems[0].text, /2026-12-14, 2026-12-15, 2026-12-16, 2026-12-17/);
});

test('the lists or an empty answer fail the run as broken, never as quiet', async () => {
  const noLists = await run({ lists: async () => { throw new Error('the public suffix list could not be fetched (HTTP 500)'); } });
  assert.deepEqual(noLists.problems.map((p) => p.key), ['lists']);
  assert.equal(noLists.complete, false);
  const empty = await run({ search: rowsSearch([]) });
  assert.deepEqual(empty.problems.map((p) => p.key), ['empty']);
  assert.equal(empty.complete, false);
});

test('the official certificate must show in the search two days after issue, else the search is behind', async () => {
  const fresh = await run({ probeCert: async () => ({ serial: '99', validFromMs: NOW - DAY }) });
  assert.deepEqual(fresh.problems, [], 'one day old: not yet due');
  const behind = await run({ probeCert: async () => ({ serial: '99', validFromMs: NOW - 3 * DAY }) });
  assert.deepEqual(behind.problems.map((p) => p.key), ['behind']);
  assert.equal(behind.complete, false);
  const unread = await run({ probeCert: async () => { throw new Error('ECONNRESET'); } });
  assert.deepEqual(unread.problems.map((p) => p.key), ['probe']);
  assert.equal(normalSerial('00:0A:1b'), 'a1b');
});

test('the test alert goes to the chat marked TEST and is never recorded as a finding', async () => {
  const c = chat();
  const r = await run({ test: true, armed: false, send: c });
  assert.deepEqual(r.problems, []);
  assert.equal(c.sent.length, 1);
  assert.match(c.sent[0], /TEST/);
  assert.match(c.sent[0], new RegExp(TEST_NAME.replace('.', '\\.')));
  assert.ok(!r.state.seen[TEST_NAME]);
  const noChat = await run({ test: true, send: null, armed: false });
  assert.deepEqual(noChat.problems.map((p) => p.key), ['test']);
});

test('the narrowing rule drops one-edit labels shorter than the name', () => {
  const ctx = { confusables: new Map(), psl: { suffixLength: (l) => (l.length ? 1 : 0) }, ownDomains: [] };
  assert.equal(matchName('vaipakm.com', ctx)?.step, 'one edit');
  assert.equal(matchName('vaipakm.com', { ...ctx, narrow: true }), null);
  assert.equal(matchName('vaipakan.com', { ...ctx, narrow: true })?.step, 'one edit');
  assert.equal(matchName('vaipakam-x.com', { ...ctx, narrow: true })?.step, 'contains');
});

test('a finding the chat refused is kept and sent once the chat is back, even after it leaves the window', async () => {
  const logged = NOW - 36 * 3600_000;
  const rows = [OWN, look('vaipakam-help.io', logged)];
  const a = await run({ search: rowsSearch(rows), send: chat(false) });
  assert.equal(a.state.pending.length, 1);
  const up = chat(true);
  const b = await run({ state: a.state, now: NOW + DAY, search: rowsSearch(rows), send: up });
  assert.equal(up.sent.length, 1, 'the kept finding is sent though the window no longer covers it');
  assert.ok(listsDomain(up.sent[0], 'vaipakam-help.io'));
  assert.deepEqual(b.state.pending, []);
  assert.ok(b.state.seen['vaipakam-help.io']);
});

test('the state is stored only encrypted, and another key cannot open it', () => {
  const st = { ...emptyState(), seen: { 'vaipakam-help.io': '2026-12-13' } };
  const key = stateKey('token-a');
  const sealed = sealState(st, key);
  assert.ok(!sealed.includes('vaipakam'), 'no domain in the stored text');
  assert.deepEqual(openState(sealed, key).seen, st.seen);
  assert.equal(openState(sealed, stateKey('token-b')), null);
  assert.equal(openState(JSON.stringify(st), key), null, 'a plain state is not accepted');
  assert.equal(openState('not json', key), null);
});

test('two blind days in a row are two different alert conditions', async () => {
  const fail = async () => ({ rows: [OWN], failed: ['%a%: HTTP 503'], searches: 23 });
  const d1 = await run({ search: fail });
  const d2 = await run({ state: d1.state, now: NOW + DAY, search: fail });
  const d3 = await run({ state: d2.state, now: NOW + 2 * DAY, search: fail });
  const k2 = d2.problems.map((p) => p.key).sort().join(',');
  const k3 = d3.problems.map((p) => p.key).sort().join(',');
  assert.notEqual(k2, k3);
});

test('every undelivered finding is kept, however many', async () => {
  const rows = [OWN, ...Array.from({ length: 700 }, (_, i) => look(`vaipakam-${i}.io`, NOW - 3600_000))];
  const a = await run({ search: rowsSearch(rows), send: chat(false) });
  assert.equal(a.state.pending.length, 700);
});

test('kept findings are sent even when the lists cannot be had', async () => {
  const a = await run({ search: rowsSearch([OWN, look('vaipakam-help.io', NOW - 3600_000)]), send: chat(false) });
  const up = chat(true);
  const b = await run({ state: a.state, now: NOW + DAY, lists: async () => { throw new Error('down'); }, send: up });
  assert.equal(up.sent.length, 1);
  assert.deepEqual(b.state.pending, []);
  assert.deepEqual(b.problems.map((p) => p.key).filter((k) => !k.startsWith('blind')), ['lists']);
});

test('when no run has completed yet, the first run\'s window start holds until one does', async () => {
  const fail = async () => ({ rows: [OWN], failed: ['%a%: HTTP 503'], searches: 23 });
  const d1 = await run({ search: fail });
  const c = chat();
  const later = NOW + 5 * DAY;
  await run({ state: d1.state, now: later, search: rowsSearch([OWN, look('vaipakam-early.io', NOW + DAY)]), send: c });
  assert.equal(c.sent.length, 1);
  assert.ok(listsDomain(c.sent[0], 'vaipakam-early.io'));
});

test('a send that stops part-way keeps only what was not told, and the next run carries on from there', async () => {
  const rows = [OWN, ...Array.from({ length: 300 }, (_, i) => look(`vaipakam-${String(i).padStart(3, '0')}.io`, NOW - 3600_000 + i))];
  const total = alertBatches(Array.from({ length: 300 }, () => ({ domain: 'vaipakam-000.io', t: NOW, step: 'one edit', name: 'vaipakam-000.io' }))).length;
  assert.ok(total > 3, 'the backlog needs several messages');
  const limited = (n) => {
    const sent = [];
    const fn = async (t) => (sent.length < n ? (sent.push(t), true) : false);
    fn.sent = sent;
    return fn;
  };
  const first = limited(2);
  const a = await run({ search: rowsSearch(rows), send: first });
  const leftA = a.state.pending.length; // the state is changed in place by the next run
  const toldA = 300 - leftA;
  assert.ok(toldA > 0 && leftA > 0);
  assert.equal(a.counts.told, toldA);
  const second = limited(2);
  const b = await run({ state: a.state, now: NOW + DAY, search: rowsSearch(rows), send: second });
  for (const t of second.sent) for (const s of first.sent) assert.notEqual(t, s, 'no message is sent twice');
  assert.ok(b.state.pending.length < leftA);
  const rest = chat();
  const c = await run({ state: b.state, now: NOW + 2 * DAY, search: rowsSearch(rows), send: rest });
  assert.deepEqual(c.state.pending, []);
  const lines = [...first.sent, ...second.sent, ...rest.sent].join('\n').split('\n');
  for (let i = 0; i < 300; i++) {
    const d = `vaipakam-${String(i).padStart(3, '0')}.io`;
    assert.equal(lines.filter((l) => l.startsWith(`- ${d} `)).length, 1, `told exactly once: ${d}`);
  }
});

test('a catch-up keeps the two-day overlap behind the last complete run', async () => {
  const d1 = await run({});
  const later = NOW + 5 * DAY;
  const c = chat();
  // Logged a day before the last complete run, but only searchable after it.
  await run({ state: d1.state, now: later, search: rowsSearch([OWN, look('vaipakam-late.io', NOW - DAY)]), send: c });
  assert.equal(c.sent.length, 1);
  assert.ok(listsDomain(c.sent[0], 'vaipakam-late.io'));
});

test('sending stops at the run\'s time limit, keeps the rest and says so, so the progress is saved', async () => {
  const rows = [OWN, ...Array.from({ length: 300 }, (_, i) => look(`vaipakam-${String(i).padStart(3, '0')}.io`, NOW - 3600_000 + i))];
  let t = 0;
  const sent = [];
  const send = async (text) => { sent.push(text); t += 10; return true; };
  const r = await run({ search: rowsSearch(rows), send, clock: () => t, sendUntilMs: 20 });
  assert.equal(sent.length, 2, 'no message is started after the limit');
  assert.ok(r.state.pending.length > 0);
  assert.equal(r.counts.told + r.state.pending.length, 300);
  const d = r.problems.find((p) => p.key === 'delivery');
  assert.match(d.text, /time for sending ran out/);
  assert.doesNotMatch(d.text, /vaipakam-/);
});
