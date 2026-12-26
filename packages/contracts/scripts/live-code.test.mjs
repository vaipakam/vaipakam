// The code a deploy left against the rehearsal's (#5225 part 6):
// contracts/script/live-code.mjs.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addressesOf, compareChain, compareLive, hashesOf, KIND, readDifferences } from '../../../contracts/script/live-code.mjs';

const a = (n) => `0x${String(n).padStart(40, '0')}`;
const temp = () => mkdtempSync(join(tmpdir(), 'live-code-'));
const entry = (name, sha256) => ({ name, sha256 });

test('the addresses are what the journals made, the records name and the address plan uses', () => {
  const root = temp();
  mkdirSync(join(root, 'b', 'Deploy.s.sol', '84532'), { recursive: true });
  mkdirSync(join(root, 'base-sepolia'));
  writeFileSync(join(root, 'b', 'Deploy.s.sol', '84532', 'run-latest.json'), JSON.stringify({ timestamp: 5, transactions: [{ transactionType: 'CREATE', contractAddress: a(1), contractName: 'One', additionalContracts: [{ address: a(2) }] }] }));
  writeFileSync(join(root, 'base-sepolia', 'addresses.json'), JSON.stringify({ one: a(1), nested: { three: a(3) } }));
  writeFileSync(join(root, 'plan.json'), JSON.stringify({ factory: a(4) }));
  const got = addressesOf('base-sepolia', { records: root, broadcast: join(root, 'b'), planFile: join(root, 'plan.json') });
  assert.deepEqual([...got], [[a(1), 'One'], [a(2), ''], [a(3), ''], [a(4), '']]);
  // A feed the rehearsal replaced: an older one is left out, a deployed one stops it.
  const row = (chain, address, how) => [chain, address, 'eth-numeraire', how, '1', '1', '2'].join('\t');
  const feeds = (...rows) => writeFileSync(join(root, 'feeds.tsv'), `${rows.join('\n')}\n`);
  const read = () => addressesOf('base-sepolia', { records: root, broadcast: join(root, 'b'), planFile: join(root, 'plan.json') });
  feeds(row('base-sepolia', a(3), 'replaced'), row('base-sepolia', a(1), 'current'), row('arb-sepolia', a(4), 'replaced'));
  assert.deepEqual([...read().keys()], [a(1), a(2), a(4)]);
  feeds(row('base-sepolia', a(2), 'replaced'));
  assert.throws(read, /replaced the code of .*, which the deploy made on base-sepolia/);
});

test('only contracts are kept: no plain wallet and no wallet with a delegation', async () => {
  const code = { [a(1)]: '0x6001\n', [a(2)]: '0x\n', [a(3)]: '0xEF010011' };
  const got = await hashesOf(new Map([[a(3), ''], [a(1), 'One'], [a(2), '']]), async (x) => code[x]);
  assert.deepEqual(Object.keys(got), [a(1)]);
  await assert.rejects(hashesOf(new Map([[a(1), '']]), async () => 'timeout'), /could not be read/);
});

test('every difference has a name, and only a listed one is excused', () => {
  const expected = { [a(1)]: entry('One', 'x'), [a(2)]: entry('Two', 'x'), [a(3)]: entry('Three', 'x'), [a(4)]: entry('', 'x'), [a(5)]: entry('Five', 'x') };
  const found = new Map([[a(1), 'x'], [a(2), 'y'], [a(3), 'y'], [a(4), '']]);
  const r = compareChain(expected, found, [{ address: a(1), name: 'One' }, { address: a(9), name: 'Extra' }], { Three: 'holds the time it was made' });
  assert.equal(r.equal, 1);
  assert.equal(r.excused.length, 1);
  assert.deepEqual(r.wrong.map((w) => w.slice(43)), ["(Two) holds other code than the rehearsal's", '(named by the records) has no code', '(Five) could not be read', '(Extra) was made and no rehearsal made it']);
});

test('the live reading passes when all is equal, and fails when a read keeps failing', async () => {
  const dir = temp();
  const file = join(dir, 'live-code.json');
  writeFileSync(file, JSON.stringify({ kind: KIND, chains: { 'base-sepolia': { [a(1)]: entry('One', 'x') } } }));
  const run = (codeHashes, chains = ['base-sepolia']) => compareLive({ expectedFile: file, chains, world: { codeHashes }, dir, out: join(dir, 'out.json'), broadcast: join(dir, 'none'), allowed: {}, say: () => {} });
  let asked = 0;
  assert.equal(await run(async () => (++asked < 3 ? null : `${a(1)} x\n`)), 0);
  assert.equal(JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'))['base-sepolia'].equal, 1);
  assert.equal(await run(async () => null), 1);
  assert.equal(await run(async () => `${a(1)} none\n`), 1);
  await assert.rejects(run(async () => '', ['arb-sepolia']), /recorded no code/);
});

test('the committed list gives a reason for each name', () => {
  readDifferences();
  const bad = join(temp(), 'list.json');
  writeFileSync(bad, JSON.stringify({ contracts: { One: 'differs' } }));
  assert.throws(() => readDifferences(bad), /without a reason/);
});
