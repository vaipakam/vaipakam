// The way on after a stopped broadcast (#5225 part 6): every rule of
// contracts/script/broadcast-ledger.mjs against a chain made here. The same
// module against a real node and a real, killed forge:
// contracts/script/lib/broadcast-ledger.test.sh.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { after, before, finishJournal, journalProblems, readForgeArgs, sameTransaction, settleDisk, signers } from '../../../contracts/script/broadcast-ledger.mjs';

const A = `0x${'a1'.repeat(20)}`;
const B = `0x${'b2'.repeat(20)}`;
const TO = `0x${'c3'.repeat(20)}`;
const URL_WITH_KEY = 'https://node.example/v2/SECRETKEY';
const hex = (n) => `0x${n.toString(16)}`;

/** A chain with one transaction per block; `pendingExtra` waits in no block. */
class Chain {
  constructor(id = 84532) {
    this.id = id;
    this.blocks = [[]];
    this.pendingExtra = {};
    this.failNext = false;
  }

  mine(tx, status = 1) {
    const hash = `0x${String(this.blocks.length).padStart(64, '0')}`;
    this.blocks.push([{ ...tx, hash, blockNumber: hex(this.blocks.length), status }]);
    return hash;
  }

  count(from, block = this.blocks.length - 1) {
    return this.blocks.slice(0, block + 1).flat().filter((t) => t.from === from).length;
  }

  rpc = async (method, params = []) => {
    const all = this.blocks.flat();
    if (method === 'eth_chainId') return hex(this.id);
    if (method === 'eth_blockNumber') return hex(this.blocks.length - 1);
    if (method === 'eth_getTransactionCount') {
      const [from, block] = params;
      if (block === 'pending') return hex(this.count(from) + (this.pendingExtra[from] ?? 0));
      return hex(this.count(from, block === 'latest' ? undefined : Number(block)));
    }
    if (method === 'eth_getBlockByNumber') return { transactions: this.blocks[Number(params[0])] };
    if (method === 'eth_getTransactionByHash') return all.find((t) => t.hash === params[0]) ?? null;
    if (method === 'eth_getTransactionReceipt') {
      const t = all.find((x) => x.hash === params[0]);
      return t ? { transactionHash: t.hash, status: hex(t.status) } : null;
    }
    throw new Error(`no ${method} here`);
  };

  fetch = async (_url, { body }) => {
    const { method, params } = JSON.parse(body);
    return { json: async () => ({ result: await this.rpc(method, params) }) };
  };
}

const tx = (from, nonce, input = '0x01') => ({ from, to: TO, value: '0x0', input, nonce: hex(nonce), gas: '0x5208', chainId: hex(84532) });
const journalOf = (txs, hashes = []) => ({ transactions: txs.map((t, i) => ({ hash: hashes[i] ?? null, transaction: t })), receipts: [], pending: ['0x1'], chain: 84532 });
const plan = [tx(A, 0), tx(A, 1), tx(B, 0), tx(A, 2)];
const goOn = (chain, journal, extra = {}) => {
  const sent = [];
  const send = async (t) => {
    sent.push(`${t.from === A ? 'A' : 'B'}${Number(t.nonce)}`);
    return chain.mine(t, chain.failNext ? 0 : 1);
  };
  return finishJournal(journal, { rpc: chain.rpc, send, since: 0, chainId: 84532, wait: async () => {}, waits: 1, ...extra }).then((j) => ({ j, sent }), (e) => ({ e: e.message, sent }));
};

test('the rest is sent from the exact next nonce, in order, and nothing twice', async () => {
  for (let landed = 0; landed <= plan.length; landed += 1) {
    const chain = new Chain();
    const hashes = plan.slice(0, landed).map((t) => chain.mine(t));
    const { j, sent } = await goOn(chain, journalOf(plan, hashes));
    assert.deepEqual(sent, ['A0', 'A1', 'B0', 'A2'].slice(landed));
    assert.deepEqual(journalProblems(j), []);
    assert.equal(j.pending.length, 0);
    assert.equal(chain.blocks.length - 1, plan.length);
  }
});

test('a transaction on the chain whose hash the journal does not know is found by its nonce', async () => {
  const chain = new Chain();
  chain.mine(tx(TO, 0));
  chain.mine(plan[0]);
  chain.mine(plan[1]);
  const { j, sent } = await goOn(chain, journalOf(plan));
  assert.deepEqual(sent, ['B0', 'A2']);
  assert.equal(j.receipts.length, 4);
});

test('what it refuses, and that nothing is sent then', async () => {
  const other = new Chain();
  other.mine(tx(A, 0, '0xff'));
  assert.match((await goOn(other, journalOf(plan))).e, /another transaction at that nonce/);

  const failed = new Chain();
  failed.mine(plan[0], 0);
  assert.match((await goOn(failed, journalOf(plan))).e, /failed on the chain; nothing after it was sent/);

  const waiting = new Chain();
  waiting.pendingExtra[A] = 1;
  const w = await goOn(waiting, journalOf(plan));
  assert.match(w.e, /still waiting to be mined; nothing was sent/);
  assert.deepEqual(w.sent, []);

  const gap = await goOn(new Chain(), journalOf([tx(A, 1)]));
  assert.match(gap.e, /not at its wallet's next nonce, which is 0/);
  assert.deepEqual(gap.sent, []);

  const early = new Chain();
  early.mine(plan[0]);
  assert.match((await goOn(early, journalOf([tx(B, 0), plan[0]]))).e, /is on the chain, but transaction 1 before it is not/);

  assert.match((await goOn(new Chain(1), journalOf(plan))).e, /another network/);
  assert.match((await goOn(new Chain(), journalOf([{ ...plan[0], authorizationList: [{}] }]))).e, /wallet authorizations/);
  assert.match((await goOn(new Chain(), journalOf([]))).e, /no transactions/);
});

test('a transaction that fails while going on stops the rest', async () => {
  const chain = new Chain();
  chain.failNext = true;
  const { e, sent } = await goOn(chain, journalOf(plan));
  assert.match(e, /failed on the chain/);
  assert.deepEqual(sent, ['A0']);
});

test('a creation, the value and the data all count for "the same transaction"', () => {
  const t = { to: TO, value: '0x1', input: '0xAB' };
  assert.ok(sameTransaction(t, { to: TO.toUpperCase().replace('0X', '0x'), value: '0x01', input: '0xab' }));
  assert.ok(sameTransaction({ input: '0x60' }, { to: null, value: '0x0', input: '0x60' }));
  for (const change of [{ to: A }, { value: '0x2' }, { input: '0xac' }]) assert.ok(!sameTransaction(t, { ...t, ...change }));
});

test('the forge arguments: the address stays out of the key, and --resume is refused', () => {
  const r = readForgeArgs(['script', 'script/X.s.sol:X', '--rpc-url', URL_WITH_KEY, '--broadcast']);
  assert.deepEqual([r.script, r.rest], ['X.s.sol', ['script', 'script/X.s.sol:X', '--broadcast']]);
  assert.throws(() => readForgeArgs(['script', 'X.s.sol', '--rpc-url', 'u', '--broadcast', '--resume']), /--resume stays refused/);
  assert.throws(() => readForgeArgs(['script', 'X.s.sol', '--broadcast']), /names no --rpc-url/);
});

const execKeys = (_cmd, args) => (args.at(-1) === 'keyA' ? A : B);
const ENV = { ADMIN_PRIVATE_KEY: 'keyA', DEPLOYER_PRIVATE_KEY: 'keyB' };

test('the signing wallets come from the keys, and in a rehearsal from the addresses', () => {
  assert.deepEqual([...signers(ENV, execKeys).keys()].sort(), [A, B]);
  assert.deepEqual(signers({ ...ENV, REHEARSE: '1', ADMIN_ADDRESS: TO }, execKeys).get(TO), ['--unlocked', '--from', TO]);
  const broken = () => signers({ X_PRIVATE_KEY: 'hush' }, () => { throw new Error('hush'); });
  assert.throws(broken, (e) => /X_PRIVATE_KEY is not a valid key/.test(e.message) && !e.message.includes('hush'));
});

test('a call over its whole life: begun, run again when nothing was sent, done, skipped', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const chain = new Chain();
  const records = join(dir, 'records');
  mkdirSync(records);
  writeFileSync(join(records, 'addresses.json'), 'before');
  const journalDir = join(dir, 'journals', 'X.s.sol', '84532');
  const lines = [];
  const settled = [];
  const ask = (fresh = true) => {
    if (fresh) rmSync(join(dir, 'ledger', 'seen.json'), { force: true });
    return before({ dir: join(dir, 'ledger'), records, broadcastRoot: join(dir, 'journals'), forgeArgs: ['script', 'X.s.sol', '--rpc-url', URL_WITH_KEY, '--broadcast'], env: ENV, log: (m) => lines.push(m), fetchImpl: chain.fetch, exec: execKeys, wait: async () => {}, settle: (d) => settled.push(readdirSync(d).filter((f) => f.startsWith('X-') && f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(d, f), 'utf8')).state).join()) });
  };
  const first = await ask();
  assert.equal(first.answer, 'run');
  // On the disk only once the entry is written, and before the word to run is given.
  assert.deepEqual(settled, ['begun']);
  writeFileSync(join(records, 'addresses.json'), 'half');
  const again = await ask();
  assert.deepEqual(again, first);
  assert.equal(readFileSync(join(records, 'addresses.json'), 'utf8'), 'before');

  mkdirSync(journalDir, { recursive: true });
  const done = journalOf([plan[0]]);
  writeFileSync(join(journalDir, 'run-latest.json'), JSON.stringify(done));
  const finish = () => after({ dir: join(dir, 'ledger'), broadcastRoot: join(dir, 'journals'), key: first.key });
  assert.throws(finish, /1 transactions were planned and 0 receipts/);
  const hash = chain.mine(plan[0]);
  writeFileSync(join(journalDir, 'run-latest.json'), JSON.stringify({ ...done, receipts: [{ status: '0x1', transactionHash: hash }] }));
  finish();
  assert.deepEqual(await ask(), { answer: 'skip', key: first.key });

  // The same arguments a second time in one line are their own call.
  const second = await ask(false);
  assert.equal(second.answer, 'run');
  assert.notEqual(second.key, first.key);

  // A wallet used since, with no journal: a person has to look.
  chain.mine(plan[1]);
  await ask();
  await assert.rejects(ask(false), /has sent something since/);

  // A journal cut off in the middle of a word is never guessed at.
  writeFileSync(join(journalDir, 'run-latest.json'), '{"transactions":[');
  await ask();
  await assert.rejects(ask(false), /cannot be read/);
  assert.ok(existsSync(join(dir, 'ledger', `${second.key}.json`)));
  assert.ok(!lines.join('\n').includes('SECRETKEY'));
});

test('a disk that cannot be settled stops the call before forge is told to run', () => {
  settleDisk(tmpdir());
  assert.throws(() => settleDisk(join(tmpdir(), 'no-such-folder-here'), (cmd, args) => { throw new Error([cmd, ...args].join(' ')); }), /^Error: sync -f /);
});
