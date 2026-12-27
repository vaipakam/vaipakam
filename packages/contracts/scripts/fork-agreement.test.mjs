// Tests for contracts/script/fork-agreement.mjs (#5225 part 5).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main, readForks } from '../../../contracts/script/fork-agreement.mjs';

const H = (c) => `0x${c.repeat(64)}`;
const GOOD = { chainId: '0x14a34', block: { hash: H('1'), stateRoot: H('2') } };

async function source(state) {
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    const { method, params } = JSON.parse(text);
    if (method === 'eth_getBlockByNumber') assert.equal(params[0], '0x64');
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: method === 'eth_chainId' ? state.chainId : state.block }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}/KEY123` };
}

/** Run the check with the three sources in the given states. */
async function run({ provider = GOOD, fork = GOOD, second = GOOD, named = true, set = true }) {
  const dir = mkdtempSync(join(tmpdir(), 'fork-agreement-'));
  const all = await Promise.all([provider, fork, second].map(source));
  const err = [];
  const [log, error] = [console.log, console.error];
  console.log = () => {};
  console.error = (l) => err.push(l);
  try {
    writeFileSync(join(dir, 'forks.tsv'), `base-sepolia\t84532\t100\t${all[1].url.replace('/KEY123', '')}\n`);
    const code = await main(['check', '--forks', join(dir, 'forks.tsv'), '--out', join(dir, 'o.json'), 'base-sepolia=BASE_SEPOLIA_RPC_URL'], {
      env: set ? { BASE_SEPOLIA_RPC_URL: all[0].url } : {},
      second: { providers: named ? { 84532: { operator: 'Other', url: all[2].url } } : {} },
      tries: 2,
      wait: 1,
    });
    const o = JSON.parse(readFileSync(join(dir, 'o.json'), 'utf8'));
    assert.ok(!err.join().includes('KEY123'));
    return { code, o, err: err.join('\n') };
  } finally {
    [console.log, console.error] = [log, error];
    for (const s of all) s.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('three equal answers confirm the fork block, and name who confirmed it', async () => {
  const r = await run({});
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.o, [{ chain: 'base-sepolia', block: 100, hash: H('1'), stateRoot: H('2'), secondProvider: 'Other' }]);
});

test("the second provider's different answer stops the run", async () => {
  for (const [second, why] of [
    [{ ...GOOD, block: { hash: H('9'), stateRoot: H('2') } }, /different block hashes/],
    [{ ...GOOD, block: { hash: H('1'), stateRoot: H('9') } }, /different state roots/],
    [{ ...GOOD, chainId: '0x1' }, /is chain 1, not 84532/],
  ]) {
    const r = await run({ second });
    assert.equal(r.code, 1);
    assert.match(r.err, why);
    assert.deepEqual(r.o, []);
  }
});

test('a fork that is not the provider\'s block, a block nobody has, no second provider and no source all stop the run', async () => {
  assert.match((await run({ fork: { ...GOOD, block: { hash: H('3'), stateRoot: H('2') } } })).err, /the provider and the fork give different/);
  assert.match((await run({ second: { ...GOOD, block: null } })).err, /does not have the block yet/);
  assert.match((await run({ named: false })).err, /names no second provider/);
  assert.match((await run({ set: false })).err, /BASE_SEPOLIA_RPC_URL is not set/);
});

test('the latest line of a chain is the fork that runs', () => {
  assert.deepEqual(readForks('a\t1\t5\thttp://127.0.0.1:8545\na\t1\t6\thttp://127.0.0.1:8546\n'), [{ chain: 'a', chainId: 1, block: 6, url: 'http://127.0.0.1:8546' }]);
});

test('the list names only forks on this machine, by plain numbers', () => {
  for (const line of ['a\t1\t5\thttps://example.org', 'a\t1\t5\thttp://127.0.0.1.example.org', 'a\tx\t5\thttp://127.0.0.1:1', 'a\t1\t5e3\thttp://127.0.0.1:1']) {
    assert.throws(() => readForks(line), /not a fork on this machine/, line);
  }
});
