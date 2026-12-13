import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstIndexAtOrAfter, byOperator } from '../src/measure.mjs';
import { logsToRead } from '../src/logList.mjs';
import { readConfig } from '../src/main.mjs';

test('firstIndexAtOrAfter finds the first entry at or after a time', async () => {
  const times = Array.from({ length: 1000 }, (_, i) => i * 10);
  assert.equal(await firstIndexAtOrAfter(1000, 4321, async (i) => times[i]), 433);
  assert.equal(await firstIndexAtOrAfter(1000, -5, async (i) => times[i]), 0);
  assert.equal(await firstIndexAtOrAfter(1000, 1e9, async (i) => times[i]), 1000);
  const near = await firstIndexAtOrAfter(1000, 4321, async (i) => times[i], 50);
  assert.ok(Math.abs(near - 433) <= 50);
});

test('byOperator ranks operators and reads the total without the one left out', () => {
  const r = byOperator([
    { operator: 'A', added: 100 },
    { operator: 'B', added: 300 },
    { operator: 'B', added: 50 },
    { operator: 'C', added: 10 },
  ]);
  assert.equal(r.busiest, 'B');
  assert.equal(r.total, 460);
  assert.equal(r.read, 110);
  assert.equal(byOperator([{ operator: 'A', added: 5 }], 'Z').read, 5);
});

test('logsToRead leaves out the one named operator, or nothing when it runs no log', () => {
  const logs = [
    { id: '1', operator: 'A' },
    { id: '2', operator: 'B' },
    { id: '3', operator: 'B' },
  ];
  assert.deepEqual(logsToRead(logs, 'B').logs.map((l) => l.id), ['1']);
  assert.equal(logsToRead(logs, null).logs.length, 3);
  const missing = logsToRead(logs, 'Z');
  assert.equal(missing.skipFound, false);
  assert.equal(missing.logs.length, 3);
});

test('the settings refuse leaving out more than one operator', () => {
  const base = { STATE_DIRECTORY: '/x', CERT_WATCH_OWN_DOMAINS: 'vaipakam.com', CERT_WATCH_SEARCH_URL: 'https://search.example/?q={q}&output=json' };
  assert.deepEqual(readConfig({ ...base, CERT_WATCH_SKIP_OPERATOR: 'Operator A' }).errors, []);
  for (const v of ['A,B', 'A;B', 'A\nB']) {
    assert.match(readConfig({ ...base, CERT_WATCH_SKIP_OPERATOR: v }).errors.join(), /more than one operator/);
  }
  assert.match(readConfig({ ...base, CERT_WATCH_SEARCH_URL: 'http://x/{q}' }).errors.join(), /CERT_WATCH_SEARCH_URL/);
  assert.match(readConfig({ ...base, CERT_WATCH_SEARCH_URL: 'https://x/' }).errors.join(), /CERT_WATCH_SEARCH_URL/);
});
