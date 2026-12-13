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
  const ok = opsChat({ token: 't', chatId: 'c', log: () => {}, sleep: async () => {}, fetchImpl: async (_u, o) => (calls.push(JSON.parse(o.body).text), { ok: true }) });
  assert.equal(await ok('z'.repeat(MESSAGE_LIMIT + 10)), true);
  assert.equal(calls.length, 2, 'a long alert goes as two messages');
  const refused = opsChat({ token: 't', chatId: 'c', log: () => {}, sleep: async () => {}, fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.equal(await refused('a'), false);
  const down = opsChat({ token: 't', chatId: 'c', log: () => {}, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(await down('a'), false);
});

test('opsChat refuses to start without the ops bot token and chat, rather than logging the text', () => {
  assert.throws(() => opsChat({ token: '', chatId: 'c' }), /TG_OPS_BOT_TOKEN/);
  assert.throws(() => opsChat({ token: 't', chatId: null }), /TG_OPS_CHAT_ID/);
});

test('opsChat paces its messages and waits out a rate limit once, as long as the chat asks', async () => {
  let t = 0;
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); t += ms; };
  let n = 0;
  const fetchImpl = async () => (++n === 2 ? { ok: false, status: 429, json: async () => ({ parameters: { retry_after: 7 } }) } : { ok: true, status: 200 });
  const send = opsChat({ token: 't', chatId: 'c', log: () => {}, sleep, clock: () => t, fetchImpl });
  assert.equal(await send('a'), true);
  assert.equal(await send('b'), true, 'the 429 is waited out and the message sent');
  assert.deepEqual(waits, [3500, 7000], "the gap before the second message, then the wait the chat asked for");
  const tooLong = opsChat({ token: 't', chatId: 'c', log: () => {}, sleep, clock: () => t, fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ parameters: { retry_after: 3600 } }) }) });
  assert.equal(await tooLong('c'), false, 'a wait over a minute ends the send for this run');
});
