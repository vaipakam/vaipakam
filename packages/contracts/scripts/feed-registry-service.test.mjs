import { strict as assert } from 'node:assert';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BaseError, ContractFunctionRevertedError, encodeErrorResult } from 'viem';
import { KIND, loadAbis } from './feed-registry-diff.mjs';
import {
  FEED_CHAINS,
  changesHash,
  judgeOwn,
  keepDirectoryFile,
  needsAlert,
  pendingFrom,
  planChains,
  readConfig,
  refusedIndex,
  runChain,
  scanProposals,
  stillToPropose,
  summarize,
  summarizeChain,
} from './feed-registry-service.mjs';

const abi = loadAbis().registry;
const USD = '0x0000000000000000000000000000000000000348';
const ZERO = '0x0000000000000000000000000000000000000000';
const addr = (n) => `0x${n.toString(16).padStart(40, '0')}`;
const ME = addr(0x111);
const OTHER = addr(0x222);
const REGISTRY = addr(0x333);
const TOK = { A: addr(0xa1), B: addr(0xb1), C: addr(0xc1) };
const FEED = { a: addr(0xfa), b: addr(0xfb), c: addr(0xfc) };

const binding = (token, feed, sym) => ({ token, quote: 'USD', quoteAddress: USD, feed, feedDecimals: 8, pair: `${sym} / USD`, heartbeat: 86400, category: 'low', directoryPath: `${sym.toLowerCase()}-usd` });
const dirOf = (bs) => bs.map((b) => ({ path: b.directoryPath, proxyAddress: b.feed, decimals: 8, heartbeat: 86400, feedCategory: 'low', docs: {} }));
const add = (token, feed, sym) => ({ base: token, quote: USD, kind: KIND.Price, expectedFeed: ZERO, feed, feedDecimals: 8, category: 0, heartbeat: 86400, pair: `${sym} / USD` });

const chain = { id: 8453, name: 'Base', slug: 'base', registry: REGISTRY };

/** Fake effects for one chain; `over` replaces any of them. */
function effects({ bindings, entries = [], onChain = [], cache = { proposals: {} }, over = {} } = {}) {
  const sent = [];
  const e = {
    sent,
    chainId: async () => 8453,
    finalized: async () => ({ number: 100n, timestamp: 1_000n }),
    latestTime: async () => 2_000n,
    proposalCount: async () => BigInt(onChain.length),
    roles: async () => ({ proposer: true, owner: false, pendingOwner: false, guardian: false }),
    registryInUse: async () => REGISTRY,
    directory: async () => ({ bytes: Buffer.from(JSON.stringify(dirOf(bindings))) }),
    bindings: async () => ({ schema: 1, bindings, manual: [] }),
    entries: async () => entries,
    proposals: async () => onChain.map((p) => ({ madeAtEpoch: 1n, ...p })),
    // No pair was changed since any proposal was made unless a test says so.
    changedAt: async () => 0n,
    scan: async () => cache,
    exposure: async (tokens) => new Map(tokens.map((t) => [t.toLowerCase(), { pledged: 0n, lent: 0n }])),
    simulatePropose: async () => {},
    send: async (kind, args) => {
      sent.push({ kind, args });
      return { hash: `0x${String(sent.length).padStart(64, '0')}`, proposalId: kind === 'propose' ? '9' : undefined };
    },
    ...over,
  };
  return e;
}

const run = (fx) => runChain({ chain, account: ME, abi, effects: fx });

test('proposes every add in one batch, with the directory hash and date', async () => {
  const bindings = [binding(TOK.A, FEED.a, 'AAA'), binding(TOK.B, FEED.b, 'BBB')];
  const fx = effects({ bindings });
  const r = await run(fx);
  assert.equal(r.status, 'sent');
  assert.equal(fx.sent.length, 1);
  const [changes, sha, date] = fx.sent[0].args;
  assert.equal(changes.length, 2);
  assert.match(sha, /^0x[0-9a-f]{64}$/);
  assert.ok(date > 20260000);
  assert.deepEqual(r.proposed[0].changes, ['AAA / USD', 'BBB / USD']);
});

test('refuses a key that is more than a proposer, a registry the guard does not read, and an unfinalized proposal', async () => {
  const bindings = [binding(TOK.A, FEED.a, 'AAA')];
  await assert.rejects(run(effects({ bindings, over: { roles: async () => ({ proposer: false }) } })), /not a proposer/);
  await assert.rejects(run(effects({ bindings, over: { roles: async () => ({ proposer: true, guardian: true }) } })), /also the registry's guardian/);
  await assert.rejects(run(effects({ bindings, over: { registryInUse: async () => addr(9) } })), /does not read the recorded registry/);
  await assert.rejects(run(effects({ bindings, over: { proposalCount: async (tag) => (tag === 'latest' ? 1n : 0n) } })), /not yet|finalized block/);
  await assert.rejects(run(effects({ bindings, over: { chainId: async () => 1 } })), /does not serve Base/);
});

test('executes its own ready proposal, waits on one not yet ready, and proposes nothing they cover', async () => {
  const bindings = [binding(TOK.A, FEED.a, 'AAA'), binding(TOK.B, FEED.b, 'BBB')];
  const pA = [add(TOK.A, FEED.a, 'AAA')];
  const pB = [add(TOK.B, FEED.b, 'BBB')];
  const onChain = [
    { id: 1n, state: 1, proposer: ME, executableAt: 1_500n, changesHash: changesHash(abi, pA) },
    { id: 2n, state: 1, proposer: ME, executableAt: 9_999n, changesHash: changesHash(abi, pB) },
  ];
  const cache = { proposals: { 1: { proposer: ME, changes: pA }, 2: { proposer: ME, changes: pB } } };
  const fx = effects({ bindings, onChain, cache });
  const r = await run(fx);
  assert.deepEqual(fx.sent.map((s) => [s.kind, s.args[0]]), [['execute', 1n]]);
  assert.deepEqual(r.executed, [{ id: '1', changes: ['AAA / USD'] }]);
  assert.equal(r.proposed.length, 0);
});

test('withdraws its own proposal the plan no longer makes, then proposes the current change', async () => {
  const bindings = [binding(TOK.A, FEED.c, 'AAA')]; // the file moved AAA to another feed
  const old = [add(TOK.A, FEED.a, 'AAA')];
  const onChain = [{ id: 3n, state: 1, proposer: ME, executableAt: 1_500n, changesHash: changesHash(abi, old) }];
  const fx = effects({ bindings, onChain, cache: { proposals: { 3: { proposer: ME, changes: old } } } });
  const r = await run(fx);
  assert.deepEqual(fx.sent.map((s) => s.kind), ['withdraw', 'propose']);
  assert.match(r.withdrawn[0].why, /AAA \/ USD/);
  assert.equal(fx.sent[1].args[0][0].feed, FEED.c);
});

test("leaves another proposer's pending proposal alone and does not duplicate it", async () => {
  const bindings = [binding(TOK.A, FEED.a, 'AAA')];
  const theirs = [add(TOK.A, FEED.a, 'AAA')];
  const onChain = [{ id: 4n, state: 1, proposer: OTHER, executableAt: 1_500n, changesHash: changesHash(abi, theirs) }];
  const fx = effects({ bindings, onChain, cache: { proposals: { 4: { proposer: OTHER, changes: theirs } } } });
  const r = await run(fx);
  assert.equal(fx.sent.length, 0);
  assert.equal(r.covered[0].proposal, 4n);
});

test('a proposal made before its pair was last changed covers nothing: its own is withdrawn, not executed, and the pair proposed again', async () => {
  const bindings = [binding(TOK.A, FEED.a, 'AAA')];
  const mine = [add(TOK.A, FEED.a, 'AAA')];
  const onChain = [{ id: 7n, state: 1, proposer: ME, executableAt: 1_500n, changesHash: changesHash(abi, mine), madeAtEpoch: 4n }];
  const cache = { proposals: { 7: { proposer: ME, changes: mine } } };
  const fx = effects({ bindings, onChain, cache, over: { changedAt: async () => 5n } });
  const r = await run(fx);
  assert.deepEqual(fx.sent.map((s) => s.kind), ['withdraw', 'propose']);
  assert.match(r.withdrawn[0].why, /AAA \/ USD.*was changed after it was made/);
  assert.equal(r.executed.length, 0);

  // Changed in the epoch it was made in, or earlier: it still applies.
  const same = effects({ bindings, onChain, cache, over: { changedAt: async () => 4n } });
  assert.deepEqual((await run(same)).executed.map((x) => x.id), ['7']);

  // Another proposer's: reported, not withdrawn, and it covers no pair.
  const theirs = [{ ...onChain[0], proposer: OTHER }];
  const other = effects({ bindings, onChain: theirs, cache, over: { changedAt: async () => 5n } });
  const o = await run(other);
  assert.deepEqual(other.sent.map((s) => s.kind), ['propose']);
  assert.match(o.outdated[0].why, /was changed after it was made/);
});

test('a proposal the registry reads as lapsed or void is not pending: its change is proposed again', async () => {
  const bindings = [binding(TOK.A, FEED.a, 'AAA')];
  const mine = [add(TOK.A, FEED.a, 'AAA')];
  for (const state of [5, 6]) {
    const onChain = [{ id: 7n, state, proposer: ME, executableAt: 1_500n, changesHash: changesHash(abi, mine) }];
    const fx = effects({ bindings, onChain, cache: { proposals: { 7: { proposer: ME, changes: mine } } } });
    const r = await run(fx);
    assert.deepEqual(fx.sent.map((s) => s.kind), ['propose']);
    assert.equal(r.executed.length, 0);
  }
});

test('with four proposals waiting it proposes nothing more, names what is left out and alerts; an executed one frees its place', async () => {
  const own = Array.from({ length: 4 }, (_, i) => ({ token: addr(0x500 + i), feed: addr(0x600 + i), sym: `W${i}` }));
  const bindings = [...own.map((o) => binding(o.token, o.feed, o.sym)), binding(TOK.A, FEED.a, 'AAA')];
  const lists = own.map((o) => [add(o.token, o.feed, o.sym)]);
  const world = (firstDue) => ({
    bindings,
    onChain: lists.map((l, i) => ({ id: BigInt(i + 1), state: 1, proposer: ME, executableAt: i === 0 ? firstDue : 9_999n, changesHash: changesHash(abi, l) })),
    cache: { proposals: Object.fromEntries(lists.map((l, i) => [i + 1, { proposer: ME, changes: l }])) },
  });
  const full = effects(world(9_999n));
  const r = await run(full);
  assert.equal(full.sent.length, 0);
  assert.deepEqual(r.noPlace, ['AAA / USD']);
  assert.ok(needsAlert({ chains: { base: r } }));
  assert.ok(summarizeChain(r).some((l) => /4 proposals waiting: AAA/.test(l)));

  const freed = effects(world(1_500n));
  const f = await run(freed);
  assert.deepEqual(freed.sent.map((x) => x.kind), ['execute', 'propose']);
  assert.deepEqual(f.noPlace, []);
});

test('proposes nothing when a pending proposal cannot be read from its event', async () => {
  const onChain = [{ id: 5n, state: 1, proposer: OTHER, executableAt: 1n, changesHash: `0x${'0'.repeat(64)}` }];
  await assert.rejects(run(effects({ bindings: [binding(TOK.A, FEED.a, 'AAA')], onChain })), /event was not found/);
  const listed = [add(TOK.A, FEED.a, 'AAA')];
  assert.throws(() => pendingFrom({ onChain, cache: { proposals: { 5: { proposer: OTHER, changes: listed } } }, abi }), /does not hash/);
});

test('never proposes a change the Safe vetoed again, but proposes a different one for the pair', async () => {
  const bindings = [binding(TOK.A, FEED.a, 'AAA'), binding(TOK.B, FEED.b, 'BBB')];
  const vetoedList = [add(TOK.A, FEED.a, 'AAA'), add(TOK.B, FEED.c, 'BBB')];
  const onChain = [{ id: 6n, state: 3, proposer: ME, executableAt: 1n, changesHash: changesHash(abi, vetoedList) }];
  const fx = effects({ bindings, onChain, cache: { proposals: { 6: { proposer: ME, changes: vetoedList } } } });
  const r = await run(fx);
  assert.deepEqual(r.vetoed, [{ pair: 'AAA / USD', proposal: '6' }]);
  assert.deepEqual(fx.sent[0].args[0].map((c) => c.pair), ['BBB / USD']);
  assert.equal(needsAlert({ chains: { base: r } }), true);
  await assert.rejects(run(effects({ bindings, onChain })), /was vetoed but its change list could not be read/);
});

test('drops a change the registry refuses on its own checks and proposes the rest', async () => {
  const bindings = [binding(TOK.A, FEED.a, 'AAA'), binding(TOK.B, FEED.b, 'BBB')];
  let calls = 0;
  const refusal = () => {
    const data = encodeErrorResult({ abi, errorName: 'FeedNotLive', args: [0n, FEED.a] });
    return new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi, data, functionName: 'propose' }) });
  };
  const fx = effects({ bindings, over: { simulatePropose: async () => { if (calls++ === 0) throw refusal(); } } });
  const r = await run(fx);
  assert.deepEqual(r.refused, [{ pair: 'AAA / USD', error: 'FeedNotLive' }]);
  assert.deepEqual(fx.sent[0].args[0].map((c) => c.pair), ['BBB / USD']);
});

test('a failed send stops the chain and is reported, with what was already sent', async () => {
  const bindings = [binding(TOK.A, FEED.a, 'AAA')];
  const fx = effects({ bindings, over: { send: async () => { throw new Error('node unreachable'); } } });
  const r = await run(fx);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /node unreachable/);
  assert.match(summarize({ chains: { base: { name: 'Base', ...r } } }), /STOPPED: node unreachable/);
  assert.equal(needsAlert({ chains: { base: r } }), true);
});

test('a quiet run does not alert', async () => {
  const b = binding(TOK.A, FEED.a, 'AAA');
  const entries = [{ base: TOK.A, quote: USD, kind: KIND.Price, feed: FEED.a, feedDecimals: 8, category: 'low', heartbeat: 86400, pair: 'AAA / USD' }];
  const r = await run(effects({ bindings: [b], entries }));
  assert.equal(r.status, 'up-to-date');
  assert.equal(needsAlert({ chains: { base: r } }), false);
  assert.match(summarize({ chains: { base: { name: 'Base', ...r } } }), /1 entries current/);
});

test('judgeOwn keeps an exact match and withdraws anything else', () => {
  const plan = { changes: [add(TOK.A, FEED.a, 'AAA')] };
  const { keep, withdraw } = judgeOwn(
    [
      { id: 1n, changes: [add(TOK.A, FEED.a, 'AAA')] },
      { id: 2n, changes: [add(TOK.B, FEED.b, 'BBB')] },
    ],
    plan,
  );
  assert.deepEqual(keep.map((p) => p.id), [1n]);
  assert.deepEqual(withdraw.map((p) => p.id), [2n]);
  assert.equal(stillToPropose(plan, keep).length, 0);
});

test('scanProposals reads in chunks from the cache and records each list', async () => {
  const ranges = [];
  const log = (id, block) => ({ blockNumber: block, args: { id, proposer: ME, changes: [add(TOK.A, FEED.a, 'AAA')] } });
  const out = await scanProposals({
    cache: { scannedTo: '9', proposals: { 1: { proposer: ME, changes: [] } } },
    fromBlock: 0n,
    toBlock: 25n,
    chunk: 10n,
    getLogs: async (f, t) => {
      ranges.push([f, t]);
      return f === 10n ? [log(2n, 12n)] : [];
    },
  });
  assert.deepEqual(ranges, [[10n, 19n], [20n, 25n]]);
  assert.equal(out.scannedTo, '25');
  assert.deepEqual(Object.keys(out.proposals), ['1', '2']);
});

test('refusedIndex reads only refusals that name an index', () => {
  const wrap = (errorName, args) =>
    new BaseError('x', { cause: new ContractFunctionRevertedError({ abi, data: encodeErrorResult({ abi, errorName, args }), functionName: 'propose' }) });
  assert.deepEqual(refusedIndex(wrap('FeedDescriptionMismatch', [2n, FEED.a]), abi), { index: 2, error: 'FeedDescriptionMismatch' });
  assert.equal(refusedIndex(wrap('NotProposer', [ME]), abi), null);
  assert.equal(refusedIndex(new Error('plain'), abi), null);
});

test('readConfig needs the key, an RPC and a state directory', () => {
  assert.throws(() => readConfig({}), /FEED_REGISTRY_PROPOSER_PRIVATE_KEY.*an RPC.*FEED_REGISTRY_STATE_DIR/);
  const cfg = readConfig({ FEED_REGISTRY_PROPOSER_PRIVATE_KEY: '1'.repeat(64), RPC_BASE: 'https://x', STATE_DIRECTORY: '/tmp/s', FEED_REGISTRY_MAX_REMOVE: '2' });
  assert.deepEqual(cfg.chains.map((c) => c.slug), ['base']);
  assert.equal(cfg.maxRemove, 2);
  assert.throws(() => readConfig({ FEED_REGISTRY_PROPOSER_PRIVATE_KEY: '1'.repeat(64), RPC_BASE: 'x', STATE_DIRECTORY: '/s', FEED_REGISTRY_MAX_REMOVE: '-1' }), /whole number/);
});

test('planChains skips a chain without a registry, a price guard or a bindings file', () => {
  const chains = FEED_CHAINS.filter((c) => c.slug === 'base' || c.slug === 'polygon');
  const deployments = { 8453: { feedRegistry: REGISTRY, diamond: addr(1), priceGuard: addr(2), deployBlock: 5 }, 137: { diamond: addr(1) } };
  const [base, polygon] = planChains(chains, deployments, (slug) => slug === 'base');
  assert.equal(base.registry, REGISTRY);
  assert.equal(base.deployBlock, 5n);
  assert.match(polygon.skipped, /feedRegistry, priceGuard/);
  assert.match(planChains([chains[0]], deployments, () => false)[0].skipped, /no reviewed bindings file/);
});

test('keepDirectoryFile keeps the newest files of one chain only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feed-dir-'));
  keepDirectoryFile(dir, 'base', Buffer.from('1'), 2, 20261201);
  keepDirectoryFile(dir, 'base', Buffer.from('2'), 2, 20261202);
  keepDirectoryFile(dir, 'polygon', Buffer.from('3'), 2, 20261202);
  keepDirectoryFile(dir, 'base', Buffer.from('4'), 2, 20261203);
  const files = readdirSync(dir);
  assert.deepEqual(files.filter((f) => f.startsWith('directory-base-')).map((f) => f.slice(15, 23)).sort(), ['20261202', '20261203']);
  assert.equal(files.filter((f) => f.startsWith('directory-polygon-')).length, 1);
});
