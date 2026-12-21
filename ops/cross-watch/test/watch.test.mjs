import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {
  armed,
  readConfig,
  judge,
  applyAccepted,
  emptyState,
  parseState,
  probeSsh,
  runOnce,
  opsChat,
  main,
} from '../src/watch.mjs';

const MIN = 60_000;
const BASE = { TG_OPS_BOT_TOKEN: 't', TG_OPS_CHAT_ID: 'c' };

test('the watch is off unless CROSS_WATCH_ENABLED is true or 1', () => {
  assert.equal(armed({}), false);
  assert.equal(armed({ CROSS_WATCH_ENABLED: 'yes' }), false);
  assert.equal(armed({ CROSS_WATCH_ENABLED: 'true' }), true);
  assert.equal(armed({ CROSS_WATCH_ENABLED: '1' }), true);
});

test('main says it is off and checks nothing when not armed', async () => {
  assert.equal(await main({}), 0);
});

test('targets parse with default and given ports, IPv6 included', () => {
  const c = readConfig({ ...BASE, CROSS_WATCH_TARGETS: 'keeper-primary=10.0.0.1, services=box.example:2222\nstandby=[2001:db8::1]:22' });
  assert.deepEqual(c.targets, [
    { label: 'keeper-primary', host: '10.0.0.1', port: 22 },
    { label: 'services', host: 'box.example', port: 2222 },
    { label: 'standby', host: '2001:db8::1', port: 22 },
  ]);
  assert.equal(c.silenceMs, 15 * MIN);
});

test('bad settings are refused by name, never echoing a value', () => {
  const bad = [
    { CROSS_WATCH_TARGETS: '' },
    { CROSS_WATCH_TARGETS: 'nolabel' },
    { CROSS_WATCH_TARGETS: 'Upper=h' },
    { CROSS_WATCH_TARGETS: 'a=h,a=h2' },
    { CROSS_WATCH_TARGETS: 'a=h:70000' },
    { CROSS_WATCH_TARGETS: 'a=h', CROSS_WATCH_SILENCE_MINUTES: '2' },
    { CROSS_WATCH_TARGETS: 'a=h', CROSS_WATCH_SILENCE_MINUTES: '7.5' },
  ];
  for (const v of bad) assert.throws(() => readConfig({ ...BASE, ...v }), (e) => !e.message.includes('h2'));
  assert.throws(() => readConfig({ CROSS_WATCH_TARGETS: 'a=secret-host' }), (e) => /TG_OPS_BOT_TOKEN/.test(e.message) && !e.message.includes('secret-host'));
});

/** Drive judge + applyAccepted as a run would, with every send accepted. */
function step(state, results, now, accept = true) {
  const { state: next, messages } = judge(state, results, now, 15 * MIN);
  return { state: applyAccepted(next, accept ? messages : []), messages };
}

test('silence for 15 minutes alerts once, recovery alerts once, nothing in between', () => {
  let s = emptyState();
  const sent = [];
  const run = (t, ok) => {
    const r = step(s, { a: ok }, t * MIN);
    s = r.state;
    sent.push(...r.messages.map((m) => `${t}:${m.kind}`));
  };
  run(0, true);
  for (const t of [5, 10]) run(t, false);
  assert.deepEqual(sent, []);
  run(15, false); // 15 minutes since the last answer at 0
  run(20, false);
  run(25, false);
  run(30, true);
  run(35, true);
  assert.deepEqual(sent, ['15:silent', '30:recovered']);
  assert.equal(s.machines.a.lastAnswerAt, 35 * MIN);
  assert.equal(s.machines.a.silentSince, null);
  assert.equal(s.machines.a.alerted, false);
});

test('a short gap that recovers before 15 minutes never alerts', () => {
  let s = emptyState();
  const all = [];
  for (const [t, ok] of [[0, true], [5, false], [10, false], [14, true], [20, false], [25, true]]) {
    const r = step(s, { a: ok }, t * MIN);
    s = r.state;
    all.push(...r.messages);
  }
  assert.equal(all.length, 0);
});

test('a machine silent from the start alerts 15 minutes after the first silent run', () => {
  let s = emptyState();
  let r = step(s, { a: false }, 0);
  s = r.state;
  r = step(s, { a: false }, 10 * MIN);
  assert.equal(r.messages.length, 0);
  s = r.state;
  r = step(s, { a: false }, 15 * MIN);
  assert.equal(r.messages.length, 1);
  assert.match(r.messages[0].text, /not answered since this watch started/);
});

test('a send the chat did not accept is owed again next run', () => {
  let s = emptyState();
  s = step(s, { a: true }, 0).state;
  let r = step(s, { a: false }, 16 * MIN, false);
  assert.equal(r.messages.length, 1);
  s = r.state;
  r = step(s, { a: false }, 21 * MIN);
  assert.equal(r.messages.length, 1, 'the silence alert is sent again');
  s = r.state;
  r = step(s, { a: false }, 26 * MIN);
  assert.equal(r.messages.length, 0, 'and only until it is accepted');
});

test('machines are judged separately and a machine no longer watched is dropped', () => {
  let s = emptyState();
  s = step(s, { a: true, b: true }, 0).state;
  const r = step(s, { a: false, b: true }, 15 * MIN);
  assert.deepEqual(r.messages.map((m) => m.label), ['a']);
  const r2 = step(r.state, { b: true }, 20 * MIN);
  assert.deepEqual(Object.keys(r2.state.machines), ['b']);
});

test('the alert text names the machine by label and says delivery is not known', () => {
  let s = step(emptyState(), { 'keeper-primary': true }, 0).state;
  const r = step(s, { 'keeper-primary': false }, 17 * MIN);
  assert.match(r.messages[0].text, /"keeper-primary"/);
  assert.match(r.messages[0].text, /17 min/);
});

test('an unreadable state file starts fresh', () => {
  assert.deepEqual(parseState('not json'), emptyState());
  assert.deepEqual(parseState('{"version":2}'), emptyState());
});

/** A local server that answers like an SSH server, or says something else, or nothing. */
async function server(greeting) {
  const srv = net.createServer((sock) => {
    if (greeting !== null) sock.write(greeting);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, port: srv.address().port };
}

test('probe: an SSH greeting is an answer; another greeting, silence and a closed port are not', async () => {
  const ssh = await server('SSH-2.0-OpenSSH_9.6\r\n');
  const http = await server('HTTP/1.1 400\r\n');
  const mute = await server(null);
  try {
    assert.equal(await probeSsh({ host: '127.0.0.1', port: ssh.port }, 2000), true);
    assert.equal(await probeSsh({ host: '127.0.0.1', port: http.port }, 2000), false);
    assert.equal(await probeSsh({ host: '127.0.0.1', port: mute.port }, 300), false);
    const closed = ssh.port;
    ssh.srv.close();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(await probeSsh({ host: '127.0.0.1', port: closed }, 2000), false);
  } finally {
    for (const s of [ssh, http, mute]) s.srv.close();
  }
});

test('runOnce saves the state, logs labels only, and reports acceptance not delivery', async () => {
  const config = readConfig({ ...BASE, CROSS_WATCH_TARGETS: 'a=hidden-host-a,b=hidden-host-b' });
  let saved = { version: 1, machines: { a: { lastAnswerAt: 0, silentSince: null, alerted: false }, b: { lastAnswerAt: 0, silentSince: null, alerted: false } } };
  const logs = [];
  const texts = [];
  const out = await runOnce({
    config,
    probe: async (t) => t.label === 'b',
    send: async (t) => (texts.push(t), true),
    readState: () => saved,
    writeState: (s) => (saved = s),
    clock: () => 16 * MIN,
    log: (l) => logs.push(l),
  });
  assert.deepEqual(out.sent, ['silent:a']);
  assert.equal(saved.machines.a.alerted, true);
  assert.ok(logs.some((l) => /accepted by Telegram/.test(l)));
  assert.ok(!logs.join('\n').includes('hidden-host'));
  assert.ok(!texts.join('\n').includes('hidden-host'));
  assert.ok(!logs.join('\n').includes('delivered'));
});

test('the chat sender names the HTTP status only, never the token', async () => {
  const logs = [];
  const send = opsChat({ token: 'SECRET', chatId: 'c', fetchImpl: async () => ({ ok: false, status: 401 }), log: (l) => logs.push(l) });
  assert.equal(await send('x'), false);
  assert.match(logs[0], /HTTP 401/);
  assert.ok(!logs[0].includes('SECRET'));
  const ok = opsChat({ token: 'SECRET', chatId: 'c', fetchImpl: async () => ({ ok: true, status: 200 }) });
  assert.equal(await ok('x'), true);
});
