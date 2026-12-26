// sanctions-service.test.mjs — #2443: what the sanctions adder and the
// sanctions delister share.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RpcRequestError, TransactionNotFoundError } from 'viem';
import { SERVICE_CHAINS, TELEGRAM_MAX_TEXT, configuredChains, createSendQueues, keepPublication, lacksFunction, notifyOps, privateKeySecret, readPrivateKey, redact, sendTransaction, writeStateFile } from './sanctions-service.mjs';

const KEY = `0x${'1'.repeat(64)}`;

test('keepPublication: keeps the newest N publications of its own prefix', () => {
  const dir = mkdtempSync(join(tmpdir(), 'keep-'));
  for (let i = 0; i < 4; i++) {
    const f = join(dir, `sdn-2026010${i}-${'a'.repeat(11)}${i}.xml`);
    writeFileSync(f, 'x');
    utimesSync(f, 1000 + i, 1000 + i);
  }
  // Another prefix's files are not counted against, or pruned by, this one.
  const plain = join(dir, `sdn-plain-20260101-${'c'.repeat(12)}.xml`);
  writeFileSync(plain, 'p');
  utimesSync(plain, 900, 900);
  writeFileSync(join(dir, 'last-run.json'), '{}');
  const dl = join(dir, 'download.xml');
  writeFileSync(dl, 'y');
  const kept = keepPublication(dl, dir, 20260307, `0x${'b'.repeat(64)}`, 2);
  assert.ok(existsSync(kept));
  assert.deepEqual(readdirSync(dir).sort(), ['last-run.json', `sdn-20260103-${'a'.repeat(11)}3.xml`, `sdn-20260307-${'b'.repeat(12)}.xml`, `sdn-plain-20260101-${'c'.repeat(12)}.xml`]);
  const dl2 = join(dir, 'download-plain.xml');
  writeFileSync(dl2, 'z');
  keepPublication(dl2, dir, 20260307, `0x${'d'.repeat(64)}`, 1, 'sdn-plain');
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith('sdn-plain-')), [`sdn-plain-20260307-${'d'.repeat(12)}.xml`]);
});

test('readPrivateKey and configuredChains', () => {
  assert.equal(readPrivateKey('K', KEY), KEY);
  // Written the way keeper.env may hold it: no 0x, spaces around it.
  assert.equal(readPrivateKey('K', KEY.slice(2)), KEY);
  assert.equal(readPrivateKey('K', `  ${KEY.slice(2)}\t`), KEY);
  assert.equal(readPrivateKey('K', ` ${KEY} `), KEY);
  assert.throws(() => readPrivateKey('K', '0x12'), /K is not a 32-byte hex key/);
  assert.throws(() => readPrivateKey('K', '12'), /K is not a 32-byte hex key/);
  assert.throws(() => readPrivateKey('K', `0x0x${'1'.repeat(62)}`), /K is not a 32-byte hex key/);
  assert.throws(() => readPrivateKey('K', `0X${'1'.repeat(64)}`), /K is not a 32-byte hex key/);
  assert.throws(() => readPrivateKey('K', `${'g'.repeat(64)}`), /K is not a 32-byte hex key/);
  assert.throws(() => readPrivateKey('K', `0x${'0'.repeat(64)}`), /not a valid secp256k1 key/);
  assert.throws(() => readPrivateKey('K', '0'.repeat(64)), /not a valid secp256k1 key/);
  assert.throws(() => readPrivateKey('K', `0x${'f'.repeat(64)}`), /not a valid secp256k1 key/);
  assert.throws(() => readPrivateKey('K', 'f'.repeat(64)), /not a valid secp256k1 key/);
  // The error never quotes the value.
  const bad = `${'a'.repeat(63)}z`;
  assert.throws(() => readPrivateKey('K', bad), (e) => !e.message.includes(bad) && !e.message.includes('a'.repeat(20)));
  const chains = configuredChains({ RPC_ARB_SEPOLIA: 'https://a', RPC_BASE: 'https://mainnet' });
  assert.deepEqual(chains.map((c) => [c.id, c.rpc]), [[421614, 'https://a']]);
  const mainnets = [1, 8453, 42161, 10, 56, 137, 1101];
  for (const c of SERVICE_CHAINS) assert.ok(!mainnets.includes(c.id), `${c.name} is a testnet`);
});

test('createSendQueues: sends on one chain run one at a time, in order, and a known failure does not stall the queue', async () => {
  const q = createSendQueues();
  const log = [];
  const slow = (tag, ms, fail) => () => new Promise((resolve, reject) => setTimeout(() => (log.push(tag), fail ? reject(Object.assign(new Error(tag), { sendOutcome: fail })) : resolve(tag)), ms));
  const a = q.run(1, slow('a', 30));
  const b = q.run(1, slow('b', 1, 'reverted'));
  const c = q.run(1, slow('c', 1, 'refused'));
  const d = q.run(1, slow('d', 1));
  const other = q.run(2, slow('x', 1));
  await assert.rejects(b, /b/);
  await assert.rejects(c, /c/);
  assert.equal(await a, 'a');
  assert.equal(await d, 'd');
  assert.equal(await other, 'x');
  assert.deepEqual(log, ['x', 'a', 'b', 'c', 'd']);
});

test('createSendQueues: a send with an unknown outcome halts that chain for the run, and only that chain', async () => {
  const q = createSendQueues();
  const ran = [];
  const lost = q.run(1, async () => {
    ran.push('lost');
    throw Object.assign(new Error('socket hang up'), { hash: '0xabc' });
  });
  const later = q.run(1, async () => ran.push('later'));
  const elsewhere = q.run(2, async () => ran.push('elsewhere'));
  await assert.rejects(lost, /socket hang up/);
  await assert.rejects(later, (e) => e.sendOutcome === 'not-sent' && /0xabc\) has an unknown outcome/.test(e.message));
  await elsewhere;
  // The halt holds for every later send on that chain.
  await assert.rejects(q.run(1, async () => ran.push('again')), /unknown outcome/);
  assert.deepEqual(ran, ['lost', 'elsewhere']);
});

test('notifyOps: skips without a token, never throws, reports a failed delivery, never leaks the token', async () => {
  assert.deepEqual(await notifyOps({ label: 'l', token: '', chatId: '1', text: 'x' }), { skipped: true });
  let body;
  const ok = await notifyOps({ label: 'sanctions adder', token: 'T0KEN', chatId: '5', text: 'hello', fetchImpl: async (url, init) => ((body = init.body), { ok: true }) });
  assert.deepEqual(ok, { delivered: true });
  assert.ok(!body.includes('T0KEN'));
  assert.equal(JSON.parse(body).text, '[sanctions adder] hello');
  assert.deepEqual(await notifyOps({ label: 'l', token: 'T', chatId: '5', text: 'x', fetchImpl: async () => ({ ok: false, status: 401 }) }), { delivered: false, reason: 'Telegram answered HTTP 401' });
  // A refusal names Telegram's own reason, so the cause is in the report; never the token.
  const refused = (description) => async () => ({ ok: false, status: 400, json: async () => ({ ok: false, error_code: 400, description }) });
  assert.deepEqual(await notifyOps({ label: 'l', token: 'T0KEN', chatId: '5', text: 'x', fetchImpl: refused('Bad Request: chat not found') }), { delivered: false, reason: 'Telegram answered HTTP 400: Bad Request: chat not found' });
  const echoed = await notifyOps({ label: 'l', token: 'T0KEN', chatId: '5', text: 'x', fetchImpl: refused(`bot T0KEN ${'z'.repeat(500)}`) });
  assert.ok(!echoed.reason.includes('T0KEN'));
  assert.ok(echoed.reason.length < 260, 'the reason is cut short');
  // An answer that is not JSON leaves the status alone.
  assert.deepEqual(await notifyOps({ label: 'l', token: 'T', chatId: '5', text: 'x', fetchImpl: async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); } }) }), { delivered: false, reason: 'Telegram answered HTTP 502' });
  const down = await notifyOps({ label: 'l', token: 'S3CRET', chatId: '5', text: 'x', fetchImpl: async () => { throw new Error('fetch https://api.telegram.org/botS3CRET/sendMessage failed'); } });
  assert.equal(down.delivered, false);
  assert.ok(!down.reason.includes('S3CRET'));
  // A report too long for Telegram is cut to fit, never refused.
  const long = await notifyOps({ label: 'l', token: 'T', chatId: '5', text: 'y'.repeat(9000), fetchImpl: async (url, init) => ((body = init.body), { ok: true }) });
  assert.deepEqual(long, { delivered: true });
  const cut = JSON.parse(body).text;
  assert.equal(cut.length, TELEGRAM_MAX_TEXT);
  assert.match(cut, /the full report is in the journal\)$/);
});

test('sendTransaction: every failure says what is known — not sent, refused, reverted — or carries the hash of an unknown one', async () => {
  const account = { address: '0x00000000000000000000000000000000000000aa' };
  const wallet = { prepareTransactionRequest: async () => ({}), signTransaction: async () => '0x01' };
  const rpcError = (message) => new RpcRequestError({ body: {}, error: { code: -32000, message }, url: 'http://rpc' });
  const refusal = rpcError('nonce too low');
  const logs = [{ address: '0x01', data: '0x', topics: [] }];
  // `lookup`: 'held' (the node has it), 'absent' (a conclusive "not found"),
  // or an Error the lookup itself failed with.
  const make = ({ sendError, lookup = 'absent', simulate, status = 'success', receiptError } = {}) => ({
    call: async () => (simulate ? Promise.reject(simulate) : {}),
    sendRawTransaction: async () => (sendError ? Promise.reject(sendError) : '0x'),
    getTransaction: async ({ hash }) =>
      lookup === 'held' ? {} : Promise.reject(lookup === 'absent' ? new TransactionNotFoundError({ hash }) : lookup),
    waitForTransactionReceipt: async () => (receiptError ? Promise.reject(receiptError) : { status, blockNumber: 7n, blockHash: '0xb', logs }),
  });
  const send = (client, extra = {}) => sendTransaction({ client, wallet, account, to: account.address, data: '0x', label: 'l', ...extra });
  // The simulation refuses it: nothing was signed.
  let submitted = false;
  await assert.rejects(send(make({ simulate: new Error('execution reverted: X') }), { onSubmitted: () => (submitted = true) }), (e) => e.sendOutcome === 'not-sent' && /X/.test(e.message));
  assert.equal(submitted, false);
  // Signed, refused by the node for a reason it names, and unknown to it.
  let hash;
  await assert.rejects(send(make({ sendError: refusal }), { onSubmitted: (h) => (hash = h) }), (e) => e.sendOutcome === 'refused' && e.message.includes(hash));
  // The same refusal, but the lookup itself failed (a timeout, a rate limit):
  // nothing says the node lacks it, so the outcome stays unknown.
  await assert.rejects(send(make({ sendError: refusal, lookup: new Error('429 too many requests') })), (e) => e.sendOutcome === undefined && e.hash === hash);
  // A JSON-RPC error naming no reason it will not take it is not a refusal.
  await assert.rejects(send(make({ sendError: rpcError('internal error') })), (e) => e.sendOutcome === undefined && e.hash === hash);
  // "already known" says the node holds it, even when a load-balanced lookup
  // answers "not found": the send goes on and waits for the receipt.
  for (const words of ['already known', 'transaction already imported', 'known transaction: 0xab']) {
    const held = await send(make({ sendError: rpcError(words) }));
    assert.equal(held.blockNumber, 7n, words);
  }
  // A dropped connection the node cannot vouch for stays unknown, by hash.
  await assert.rejects(send(make({ sendError: new Error('socket hang up') })), (e) => e.sendOutcome === undefined && e.hash === hash && /socket hang up/.test(e.message));
  // A receipt that never comes is unknown too.
  await assert.rejects(send(make({ receiptError: new Error('timed out') })), (e) => e.sendOutcome === undefined && e.hash === hash);
  // Included and reverted is known.
  await assert.rejects(send(make({ status: 'reverted' })), (e) => e.sendOutcome === 'reverted');
  // The node has it (a retry answered "already known"): the send goes on, and
  // the receipt's logs come back with it.
  const sent = await send(make({ sendError: refusal, lookup: 'held' }));
  assert.equal(sent.blockNumber, 7n);
  assert.deepEqual(sent.logs, logs);
});

test('redact: an RPC URL and its key never reach a report, in any of the forms viem prints', () => {
  const rpc = 'https://base-sepolia.g.alchemy.com/v2/SECRETKEY123?x=1';
  const msg = `HTTP request failed.\n\nURL: ${rpc}\nRequest body: {}\nalso https://base-sepolia.g.alchemy.com/v2/SECRETKEY123 and /v2/SECRETKEY123`;
  const out = redact(msg, [rpc, KEY]);
  assert.ok(!out.includes('SECRETKEY123'), out);
  assert.match(out, /<redacted>/);
  assert.equal(redact(`key ${KEY}`, [undefined, KEY]), 'key <redacted>');
});

test('privateKeySecret: redaction removes the key in either form, whichever form the setting holds', () => {
  const body = KEY.slice(2);
  for (const setting of [KEY, body, `  ${body} `, ` ${KEY}\t`]) {
    const secret = privateKeySecret(setting);
    assert.equal(secret, body);
    assert.equal(redact(`a ${KEY} b ${body} c`, [secret]), 'a 0x<redacted> b <redacted> c');
  }
  assert.equal(privateKeySecret(undefined), '');
  assert.equal(privateKeySecret('   '), '');
});

test('writeStateFile: replaces the file whole, and reports a failure instead of throwing it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'state-'));
  try {
    assert.equal(writeStateFile(dir, 'last-run.json', { n: 1n, ok: true }), null);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'last-run.json'), 'utf8')), { n: '1', ok: true });
    assert.equal(writeStateFile(dir, 'last-run.json', { n: 2 }), null);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'last-run.json'), 'utf8')), { n: 2 });
    assert.deepEqual(readdirSync(dir), ['last-run.json'], 'no temporary file is left behind');
    // A directory that cannot take the file (here, gone) is a message, not a throw.
    const gone = join(dir, 'missing');
    assert.match(writeStateFile(gone, 'relay.json', {}), /ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lacksFunction: only code that is shown not to hold the selector proves it', async () => {
  const of = (code) => lacksFunction({ getCode: async () => code }, '0x01', 'adderAdditionsLeftToday()'); // 0xc6ddf2f0
  assert.equal(await of('0x608060405260043610'), true);
  assert.equal(await of('0x608063c6ddf2f0146100'), false);
  assert.equal(await of('0x608063C6DDF2F0146100'), false);
  // The compiler may drop a constant's trailing zero bits and shift it back.
  assert.equal(await of('0x6080630c6ddf2f60041b'), false);
  await assert.rejects(of('0x'), /no contract code/);
  await assert.rejects(of(undefined), /no contract code/);
});
