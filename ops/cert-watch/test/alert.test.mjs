import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitMessage, opsChat, outbox, OUTBOX_LIMIT, MESSAGE_LIMIT } from '../src/alert.mjs';
import { emptyState } from '../src/state.mjs';

test('splitMessage keeps a short text whole and cuts a long one at line ends under the limit', () => {
  assert.deepEqual(splitMessage('one line'), ['one line']);
  const text = Array.from({ length: 300 }, (_, i) => `line ${i} ${'x'.repeat(30)}`).join('\n');
  const parts = splitMessage(text);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= MESSAGE_LIMIT));
  assert.equal(parts.join('\n'), text);
  // A single line longer than the limit is cut inside it.
  assert.ok(splitMessage('y'.repeat(MESSAGE_LIMIT * 2 + 5)).every((p) => p.length <= MESSAGE_LIMIT));
});

test('opsChat answers false when the chat refuses or cannot be reached, true when every part is taken', async () => {
  const calls = [];
  const ok = opsChat({ token: 't', chatId: 'c', log: () => {}, fetchImpl: async (_u, o) => (calls.push(JSON.parse(o.body).text), { ok: true }) });
  assert.equal(await ok('z'.repeat(MESSAGE_LIMIT + 10)), true);
  assert.equal(calls.length, 2, 'a long alert goes as two messages');
  const refused = opsChat({ token: 't', chatId: 'c', log: () => {}, fetchImpl: async () => ({ ok: false, status: 429 }) });
  assert.equal(await refused('a'), false);
  const down = opsChat({ token: 't', chatId: 'c', log: () => {}, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(await down('a'), false);
});

test('the outbox keeps an alert the chat did not take, in order, and delivers it on a later flush', async () => {
  const state = emptyState();
  const delivered = [];
  let up = false;
  const box = outbox(state, async (text) => (up ? (delivered.push(text), true) : false), { log: () => {} });
  await box.send('first');
  await box.send('second');
  assert.equal(await box.flush(), false);
  assert.deepEqual(state.outbox.map((m) => m.text), ['first', 'second'], 'nothing is dropped while the chat is down');
  up = true;
  assert.equal(await box.flush(), true);
  assert.deepEqual(delivered, ['first', 'second']);
  assert.equal(state.outbox.length, 0);
});

test('past its limit the outbox drops the oldest and says how many', async () => {
  const state = emptyState();
  const box = outbox(state, async () => false, { log: () => {} });
  for (let i = 0; i < OUTBOX_LIMIT + 3; i++) await box.send(`alert ${i}`);
  assert.equal(state.outbox.length, OUTBOX_LIMIT);
  assert.match(state.outbox[0].text, /^Certificate watch: 4 older alerts could not be sent/);
  assert.equal(state.outbox.at(-1).text, `alert ${OUTBOX_LIMIT + 2}`);
});
