import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitMessage, opsChat, MESSAGE_LIMIT } from '../src/alert.mjs';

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

test('opsChat refuses to start without the ops bot token and chat, rather than logging the text', () => {
  assert.throws(() => opsChat({ token: '', chatId: 'c' }), /TG_OPS_BOT_TOKEN/);
  assert.throws(() => opsChat({ token: 't', chatId: null }), /TG_OPS_CHAT_ID/);
});
