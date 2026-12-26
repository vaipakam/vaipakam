// Tests for contracts/script/rpc-forwarder.mjs (#5225 part 5).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { READS, judge, listen, notNow, readAddresses, storageRead, target } from '../../../contracts/script/rpc-forwarder.mjs';

const SECOND = { providers: { 84532: { operator: 'Other', url: 'https://rpc.other.example/x' } } };
const call = (method, extra = {}) => ({ jsonrpc: '2.0', id: 7, method, params: [], ...extra });

/** A provider that records what reached it and answers as told. */
async function provider(answer) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    seen.push(text);
    const [status, body] = answer(JSON.parse(text), seen.length);
    res.writeHead(status);
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { seen, server, url: new URL(`http://127.0.0.1:${server.address().port}/v2/SECRETKEY123`) };
}

async function forward(p, body) {
  const logs = [];
  const f = await listen('BASE_SEPOLIA_RPC_URL', p.url, { log: (l) => logs.push(l), wait: 1 });
  try {
    const r = await fetch(`http://127.0.0.1:${f.address().port}`, { method: 'POST', body: JSON.stringify(body) });
    return { status: r.status, text: await r.text(), logs };
  } finally {
    f.close();
    p.server.close();
  }
}

test('nothing that changes a chain or a node is let through, alone or inside a batch', () => {
  for (const m of ['eth_sendRawTransaction', 'eth_sendTransaction', 'eth_sendRawTransactionSync', 'eth_sign', 'personal_sign', 'anvil_setCode', 'evm_mine', 'debug_traceTransaction', 'ETH_CHAINID', '']) {
    assert.ok(!READS.has(m), m);
    assert.equal(judge(JSON.stringify(call(m))).refuse.error.code, -32601, m);
  }
  const batch = judge(JSON.stringify([call('eth_chainId'), call('eth_sendRawTransaction')]));
  assert.equal(batch.refuse.length, 2);
  assert.deepEqual(batch.methods, ['eth_sendRawTransaction']);
});

test('what is judged is what is sent: a second "method" key cannot hide a transaction', () => {
  const text = '{"id":1,"method":"eth_sendRawTransaction","method":"eth_chainId","params":[],"extra":"eth_sendRawTransaction"}';
  assert.equal(judge(text).forward, '{"id":1,"method":"eth_chainId","params":[]}');
});

test('a user name and password in the address go into the header, and reach the provider', async () => {
  const { url, headers } = target(new URL('https://us%40er:p%3Ass@rpc.example/v2/KEY?a=1'));
  assert.equal(url.href, 'https://rpc.example/v2/KEY?a=1');
  assert.equal(headers.authorization, `Basic ${Buffer.from('us@er:p:ss').toString('base64')}`);
  assert.equal(target(new URL('https://rpc.example/')).headers.authorization, undefined);
  const p = await provider(() => [200, '{"jsonrpc":"2.0","id":7,"result":"0x1"}']);
  p.url.username = 'user';
  p.url.password = 'password';
  assert.equal(JSON.parse((await forward(p, call('eth_chainId'))).text).result, '0x1');
  assert.throws(() => readAddresses('BASE_SEPOLIA_RPC_URL=https://a%ff:b@rpc.example/', SECOND), /cannot be read/);
});

test('a body that is no JSON-RPC request is refused', () => {
  for (const text of ['', 'x', '[]', '1', 'null', '[null]', '{"method":5}', '[[{"method":"eth_chainId"}]]']) assert.ok(judge(text).refuse, text);
});

test('addresses: https only, once each, and never the second provider\'s operator; no refusal prints one', () => {
  assert.equal(readAddresses('A_RPC_URL=https://x.example/KEY\n\nB_RPC_URL=https://y.example/KEY\n', SECOND).length, 2);
  for (const [text, why] of [
    ['A_RPC_URL=http://x.example/KEY1234', /not an https address/],
    ['A_RPC_URL=https://eu.other.example/KEY1234', /second provider/],
    ['A_RPC_URL=https://x.example/KEY1234\nA_RPC_URL=https://z.example/KEY1234', /given twice/],
    ['PRIVATE_KEY=KEY1234', /takes one/],
    ['A_RPC_URL=KEY1234', /not an address/],
    ['A_RPC_URL=', /empty/],
    ['', /no address/],
  ]) {
    assert.throws(() => readAddresses(text, SECOND), (e) => why.test(e.message) && !e.message.includes('KEY1234'), text);
  }
});

test('a transaction gets an error and never reaches the provider', async () => {
  const p = await provider(() => [200, '{}']);
  const r = await forward(p, call('eth_sendRawTransaction', { params: ['0x02'] }));
  assert.match(JSON.parse(r.text).error.message, /only reads/);
  assert.equal(p.seen.length, 0);
  assert.match(r.logs[0], /refused "eth_sendRawTransaction"/);
});

test('a read is passed on, asked again when the provider is busy, and its answer carries no part of the address', async () => {
  const p = await provider((c, n) => (n < 3 ? [429, 'slow down'] : [200, JSON.stringify({ jsonrpc: '2.0', id: c.id, result: 'https://host/v2/SECRETKEY123' })]));
  const r = await forward(p, call('eth_chainId'));
  assert.equal(p.seen.length, 3);
  assert.equal(JSON.parse(r.text).id, 7);
  assert.ok(!r.text.includes('SECRETKEY123'));
});

const failed = (message, extra = {}) => JSON.stringify({ jsonrpc: '2.0', id: 7, error: { code: -32000, message, ...extra } });

test('an answer that only says "not now" is asked again, and the last one is passed on', async () => {
  const p = await provider((c, n) => [200, n < 3 ? failed('historical state 0xab is not available') : JSON.stringify({ jsonrpc: '2.0', id: c.id, result: '0x1' })]);
  assert.equal(JSON.parse((await forward(p, call('eth_getStorageAt'))).text).result, '0x1');
  assert.equal(p.seen.length, 3);
  const q = await provider(() => [200, failed('missing trie node 83e9')]);
  assert.match(JSON.parse((await forward(q, call('eth_getStorageAt'))).text).error.message, /missing trie node/);
  assert.equal(q.seen.length, 5);
});

test('an execution\'s own error is the answer, whatever words it uses', async () => {
  for (const t of [failed('execution reverted: rate limit exceeded', { code: 3, data: '0x08c379a0' }), failed('execution reverted: temporarily closed'), failed('method not found', { code: -32601 }), '{"id":7,"result":"rate limit"}', 'x', 'null', '{"error":{"code":1}}']) assert.ok(!notNow(t), t);
  assert.ok(notNow(`[{"id":1,"result":"0x"},${failed('rate limit exceeded', { code: -32005 })}]`));
  const p = await provider(() => [200, failed('execution reverted: please retry')]);
  await forward(p, call('eth_call'));
  assert.equal(p.seen.length, 1);
});

test('a provider that refuses is reported by its status alone', async () => {
  const p = await provider(() => [401, 'bad key SECRETKEY123']);
  const r = await forward(p, call('eth_chainId'));
  assert.equal(r.status, 502);
  assert.ok(!`${r.text}${r.logs}`.includes('SECRETKEY123'));
  assert.match(r.logs[0], /answered 401/);
});

test('storage of an account that was empty at the block is answered as zero; any doubt goes to the provider', async () => {
  const at = '0x000000000000000000000000000000000000dEaD';
  const slot = `0x${'1'.repeat(64)}`;
  const read = (block, id = 7) => call('eth_getStorageAt', { id, params: [at, slot, block] });
  const node = (code, count) => (c) => [200, JSON.stringify({ jsonrpc: '2.0', id: c.id, result: { eth_getCode: code, eth_getTransactionCount: count, eth_getStorageAt: '0x5' }[c.method] })];
  const asked = (p) => p.seen.filter((t) => t.includes('eth_getStorageAt')).length;

  const empty = await provider(node('0x', '0x0'));
  const f = await listen('BASE_SEPOLIA_RPC_URL', empty.url, { log: () => {}, wait: 1 });
  const hash = { blockHash: `0x${'a'.repeat(64)}` };
  for (const [id, block] of [[1, '0x10'], [2, '0x10'], [3, hash], [4, hash]]) {
    const r = await fetch(`http://127.0.0.1:${f.address().port}`, { method: 'POST', body: JSON.stringify(read(block, id)) });
    assert.deepEqual(await r.json(), { jsonrpc: '2.0', id, result: `0x${'0'.repeat(64)}` });
  }
  f.close();
  empty.server.close();
  assert.equal(empty.seen.length, 4, 'the account is looked up once per block');

  for (const [code, count] of [['0x60', '0x0'], ['0x', '0x1'], [undefined, '0x0'], ['0x', null]]) {
    const p = await provider(node(code, count));
    assert.equal(JSON.parse((await forward(p, read('0x10'))).text).result, '0x5');
    assert.equal(asked(p), 1);
  }
  const latest = await provider(node('0x', '0x0'));
  assert.equal(JSON.parse((await forward(latest, read('latest'))).text).result, '0x5');
  assert.equal(latest.seen.length, 1);
  for (const params of [[[at], slot, '0x10'], [at, slot], [at, slot, { blockHash: '0x1' }], []]) {
    assert.equal(storageRead(JSON.stringify(call('eth_getStorageAt', { params }))), null);
  }
});
