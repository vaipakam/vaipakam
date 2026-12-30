/**
 * The due price change alert: a change of the price-feed registry or the
 * price guard whose wait is over and that nobody carried out is told to the
 * ops chat once a day, and a change that was not read changes nothing.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { pad, stringToHex, toHex, type Address, type Hex, type PublicClient } from 'viem';
import {
  checkPriceChanges,
  d1PairQueue,
  describeReport,
  dueEntry,
  GUARD_KINDS,
  GUARD_SOURCES,
  LOG_RANGE,
  LOG_RANGES_PER_LOOK,
  LOOK_INTERVAL_MS,
  nextLookMs,
  pairKey,
  pairLabel,
  proposalKey,
  PROPOSALS_PER_LOOK,
  removalKey,
  RETRY_AFTER_MS,
  type GuardPair,
  type PriceChangeDeps,
} from '../src/priceChangeDue';
import type { OpsAlertEntry } from '../src/opsAlert';
import { createSqliteD1 } from './helpers/sqliteD1';

const WORK = readFileSync(new URL('../migrations/0003_keeper_work.sql', import.meta.url), 'utf8');
const SOURCE = readFileSync(new URL('../../../contracts/src/oracle/PriceGuardState.sol', import.meta.url), 'utf8');
const CHAIN = { id: 84532, name: 'Base Sepolia' };
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Address;
const GUARD = '0x00000000000000000000000000000000000000a1' as Address;
const REGISTRY = '0x00000000000000000000000000000000000000b1' as Address;
const NONE = '0x0000000000000000000000000000000000000000' as Address;
const ASSET = '0x00000000000000000000000000000000000000c1' as Address;
const NOW = 2_000_000_000n;
const DAY = 86_400n;
const LIFETIME = 14n * DAY;
const PYTH: GuardPair = { kind: 6, subject: toHex(0, { size: 32 }) };
const FEED: GuardPair = { kind: 14, subject: pad(ASSET) };

/** The names of a Solidity enum, comments removed. */
function enumNames(name: string): string[] {
  const code = SOURCE.replace(/\/\/.*$/gm, '');
  return new RegExp(`enum ${name} \\{([^}]*)\\}`)
    .exec(code)![1]!
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean);
}

interface World {
  guard: Address;
  registry: Address;
  /** Proposal id to its state and due time. */
  proposals: Map<bigint, { state: number; at: bigint }>;
  /** What waits on the guard: at the latest block, and at the finalized one. */
  waiting: Map<string, bigint>;
  waitingFinal: Map<string, bigint> | null;
  removals: Map<number, bigint>;
  logs: { pair: GuardPair; block: bigint }[];
  finalized: bigint;
  /** Function names whose reads fail. */
  broken: Set<string>;
  ranges: [bigint, bigint][];
}

const nameOf = (kind: number, subject: Hex): string => `${kind}:${subject.toLowerCase()}`;

function harness() {
  const { d1 } = createSqliteD1([WORK]);
  const world: World = {
    guard: GUARD,
    registry: REGISTRY,
    proposals: new Map(),
    waiting: new Map(),
    waitingFinal: null,
    removals: new Map(),
    logs: [],
    finalized: 1_000n,
    broken: new Set(),
    ranges: [],
  };
  const client = {
    getBlock: async ({ blockTag }: { blockTag: string }) =>
      blockTag === 'finalized' ? { number: world.finalized, timestamp: NOW - 900n } : { number: world.finalized + 50n, timestamp: NOW },
    getLogs: async ({ address, fromBlock, toBlock }: { address: Address; fromBlock: bigint; toBlock: bigint }) => {
      if (world.broken.has('getLogs')) throw new Error('logs down');
      expect(address).toBe(GUARD);
      world.ranges.push([fromBlock, toBlock]);
      return world.logs.filter((l) => l.block >= fromBlock && l.block <= toBlock).map((l) => ({ args: l.pair, blockNumber: l.block }));
    },
    readContract: async ({ address, functionName, args, blockNumber }: { address: Address; functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) => {
      if (world.broken.has(functionName)) throw new Error(`${functionName} down`);
      const [a, b] = args ?? [];
      if (address === DIAMOND) return world.guard;
      if (address === REGISTRY) {
        if (functionName === 'proposalCount') return BigInt(world.proposals.size);
        const p = world.proposals.get(a as bigint)!;
        if (functionName === 'lapsesAt') return p.at + LIFETIME;
        return [`0x${'11'.repeat(32)}`, `0x${'22'.repeat(32)}`, 20261201, p.at, DIAMOND, p.state, false, 0n, 0n];
      }
      switch (functionName) {
        case 'feedRegistry':
          return world.registry;
        case 'pendingChange': {
          const from = blockNumber !== undefined && world.waitingFinal ? world.waitingFinal : world.waiting;
          return [toHex(1, { size: 32 }), from.get(nameOf(a as number, b as Hex)) ?? 0n];
        }
        case 'lapsesAt':
          return world.waiting.get(nameOf(a as number, b as Hex))! + LIFETIME;
        case 'secondaryRemovalAt':
          return world.removals.get(a as number) ?? 0n;
        case 'secondaryRemovalLapsesAt':
          return world.removals.get(a as number)! + LIFETIME;
        default:
          throw new Error(`unexpected read ${functionName}`);
      }
    },
  } as unknown as PublicClient;
  const posts: { header: string; entries: readonly OpsAlertEntry[]; footer: string }[] = [];
  const cleared: string[] = [];
  const deps: PriceChangeDeps = {
    client,
    queue: (guard) => d1PairQueue(d1 as never, CHAIN.id, guard),
    floor: 100,
    send: async (header, entries, footer) => {
      posts.push({ header: header(entries.length), entries, footer });
      return 'sent';
    },
    clear: async (keys) => void cleared.push(...keys),
  };
  const queued = () => d1PairQueue(d1 as never, CHAIN.id, GUARD).open(1_000);
  return { world, deps, posts, cleared, queued, look: () => checkPriceChanges(CHAIN, DIAMOND, deps) };
}

let h: ReturnType<typeof harness>;
beforeEach(() => {
  h = harness();
});

describe('names', () => {
  it("lists the guard's kinds and sources as its source does", () => {
    expect([...GUARD_KINDS]).toEqual(enumNames('Kind'));
    expect([...GUARD_SOURCES]).toEqual(enumNames('Source'));
  });

  it('says what a change names: an asset, a source, a symbol, or nothing', () => {
    expect(pairLabel(PYTH)).toBe('PythOracle');
    expect(pairLabel(FEED)).toBe(`FeedMaxStaleness of ${ASSET}`);
    expect(pairLabel({ kind: 11, subject: toHex(2, { size: 32 }) })).toBe('SecondarySource of Dia');
    expect(pairLabel({ kind: 11, subject: toHex(0, { size: 32 }) })).toBe('SecondarySource of Tellor');
    const symbol = stringToHex('USDC', { size: 32 });
    expect(pairLabel({ kind: 16, subject: symbol })).toBe(`StableRef of ${symbol}`);
    expect(pairLabel({ kind: 200, subject: PYTH.subject })).toBe('kind 200');
  });
});

describe('the registry', () => {
  it('tells of a waiting proposal whose time has come, and of no other', async () => {
    h.world.proposals.set(1n, { state: 2, at: NOW - DAY }); // executed
    h.world.proposals.set(2n, { state: 1, at: NOW }); // due this second
    h.world.proposals.set(3n, { state: 1, at: NOW + 1n }); // not yet
    h.world.proposals.set(4n, { state: 5, at: NOW - 20n * DAY }); // lapsed
    const r = await h.look();
    expect(r.due.map((d) => d.key)).toEqual([proposalKey(CHAIN.id, REGISTRY, 2n)]);
    expect(r.due[0]).toMatchObject({ dueAt: NOW, lapsesAt: NOW + LIFETIME, contract: REGISTRY });
    expect(h.cleared).toEqual(expect.arrayContaining([1n, 3n, 4n].map((i) => proposalKey(CHAIN.id, REGISTRY, i))));
    expect(h.cleared).not.toContain(proposalKey(CHAIN.id, REGISTRY, 2n));
    expect(r.unread).toEqual([]);
    expect(h.posts).toHaveLength(1);
    expect(h.posts[0]!.header).toContain('1 change(s)');
    expect(h.posts[0]!.footer).toContain('The keeper does not apply them');
  });

  it('reads the newest proposals and says how many it left', async () => {
    for (let i = 1; i <= PROPOSALS_PER_LOOK + 3; i++) h.world.proposals.set(BigInt(i), { state: 1, at: NOW - 1n });
    const r = await h.look();
    expect(r.due).toHaveLength(PROPOSALS_PER_LOOK);
    expect(r.due[0]!.key).toBe(proposalKey(CHAIN.id, REGISTRY, BigInt(PROPOSALS_PER_LOOK + 3)));
    expect(describeReport(r)).toContain('registry proposals 1..3 not looked at');
  });
});

describe('the guard', () => {
  it('tells of a due change its logs named, by what the guard answers now', async () => {
    h.world.logs.push({ pair: PYTH, block: 200n }, { pair: PYTH, block: 210n }, { pair: FEED, block: 220n });
    h.world.waiting.set(nameOf(PYTH.kind, PYTH.subject), NOW - 5n);
    h.world.waiting.set(nameOf(FEED.kind, FEED.subject), NOW + DAY);
    const r = await h.look();
    expect(r.due.map((d) => d.key)).toEqual([pairKey(CHAIN.id, GUARD, PYTH)]);
    const line = dueEntry(r.due[0]!);
    expect(line.id).toBe('price setting PythOracle');
    expect(line.detail).toContain('due since 2033-05-18 03:33 UTC');
    expect(line.detail).toContain('lapses after 2033-06-01 03:33 UTC');
    expect(line.detail).toContain(`executeChange(6, ${PYTH.subject}) on ${GUARD}`);
    // Both still wait, so both stay queued.
    expect(await h.queued()).toHaveLength(2);
    expect(h.cleared).toContain(pairKey(CHAIN.id, GUARD, FEED));
  });

  it('retires a pair only once the finalized block shows nothing waiting, and drops its alert at once', async () => {
    h.world.logs.push({ pair: PYTH, block: 200n });
    h.world.waitingFinal = new Map([[nameOf(PYTH.kind, PYTH.subject), NOW - 5n]]);
    const r = await h.look(); // applied in a block that is not final yet
    expect(r.due).toEqual([]);
    expect(h.cleared).toContain(pairKey(CHAIN.id, GUARD, PYTH));
    expect(await h.queued()).toHaveLength(1);
    h.world.waitingFinal = new Map();
    await h.look();
    expect(await h.queued()).toHaveLength(0);
  });

  it('reads the logs once: from the deploy block, then from where it stopped', async () => {
    h.world.finalized = 100n + LOG_RANGE * BigInt(LOG_RANGES_PER_LOOK) + 7n;
    const first = await h.look();
    expect(h.world.ranges[0]).toEqual([100n, 100n + LOG_RANGE - 1n]);
    expect(h.world.ranges).toHaveLength(LOG_RANGES_PER_LOOK);
    expect(first.unread.join()).toContain('later proposal logs');
    h.world.ranges.length = 0;
    const second = await h.look();
    expect(h.world.ranges).toEqual([[100n + LOG_RANGE * BigInt(LOG_RANGES_PER_LOOK), h.world.finalized]]);
    expect(second.unread).toEqual([]);
  });

  it('tells of a due removal of a second price source', async () => {
    h.world.removals.set(1, NOW - 1n);
    h.world.removals.set(2, NOW + 1n);
    const r = await h.look();
    expect(r.due.map((d) => [d.key, d.what])).toEqual([[removalKey(CHAIN.id, GUARD, 1), 'removal of the second price source Api3']]);
    expect(h.cleared).toEqual(expect.arrayContaining([removalKey(CHAIN.id, GUARD, 0), removalKey(CHAIN.id, GUARD, 2)]));
  });
});

describe('what cannot be read', () => {
  it('changes no alert, is named, and does not hide the other contract', async () => {
    h.world.proposals.set(1n, { state: 1, at: NOW - 1n });
    h.world.logs.push({ pair: PYTH, block: 200n });
    h.world.waiting.set(nameOf(PYTH.kind, PYTH.subject), NOW - 5n);
    h.world.broken.add('pendingChange');
    const r = await h.look();
    expect(r.due.map((d) => d.key)).toEqual([proposalKey(CHAIN.id, REGISTRY, 1n)]);
    expect(r.unread).toEqual(['the change to PythOracle']);
    expect(h.cleared).not.toContain(pairKey(CHAIN.id, GUARD, PYTH));
    expect(await h.queued()).toHaveLength(1);
  });

  it('still asks the guard of the queued pairs when its logs do not answer', async () => {
    h.world.logs.push({ pair: PYTH, block: 200n });
    h.world.waiting.set(nameOf(PYTH.kind, PYTH.subject), NOW + 5n);
    await h.look();
    h.world.waiting.set(nameOf(PYTH.kind, PYTH.subject), NOW - 5n);
    h.world.broken.add('getLogs');
    h.world.broken.add('proposalCount');
    h.world.finalized += 10n;
    const r = await h.look();
    expect(r.due.map((d) => d.key)).toEqual([pairKey(CHAIN.id, GUARD, PYTH)]);
    expect(r.unread).toHaveLength(2);
  });

  it('says so when the Diamond names no guard, or the guard no registry', async () => {
    h.world.registry = NONE;
    expect(describeReport(await h.look())).toContain('registry=none');
    h.world.guard = NONE;
    const r = await h.look();
    expect(r).toMatchObject({ guard: null, due: [], unread: [] });
    expect(h.posts).toEqual([]);
  });

  it('is looked at again sooner', () => {
    expect(nextLookMs(true, 0)).toBe(LOOK_INTERVAL_MS);
    expect(nextLookMs(false, 0)).toBe(RETRY_AFTER_MS);
  });
});
