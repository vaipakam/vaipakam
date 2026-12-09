/**
 * #4009 — the cross-check reading pass: the keeper's backing for the price
 * guard's `noteCrossCheckWait` and `noteCrossCheckDivergence`, run against a
 * fake Diamond and guard that apply the notes' own rules (a wait may be noted
 * only while `waitNoteable`; a divergence note records its start while one
 * diverges and clears it once none does).
 */
import { describe, expect, it } from 'vitest';
import { ContractFunctionRevertedError, type Address, type Hex, type PublicClient } from 'viem';
import {
  ABI,
  ASSETS_PER_RUN,
  alertTexts,
  describeReport,
  noteOnce,
  notesDue,
  toCrossCheckView,
  type CrossCheckDeps,
  type CrossCheckView,
} from '../src/crossCheckReading';
import type { KeeperContext } from '../src/keeper';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const GUARD: Address = '0x00000000000000000000000000000000000000a1';
const WETH: Address = '0x00000000000000000000000000000000000000e1';
const USDC: Address = '0x00000000000000000000000000000000000000e2';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const ZERO: Address = '0x0000000000000000000000000000000000000000';
const FEED: Hex = `0x${'ab'.repeat(32)}`;
const NO_FEED: Hex = `0x${'00'.repeat(32)}`;
const NOW = 1_800_000_000n;

interface AssetState {
  feedId: Hex;
  needed: boolean;
  readingCounts: boolean;
  diverging: boolean;
  waitNotedAt: bigint;
  divergentSince: bigint;
}

function state(over: Partial<AssetState> = {}): AssetState {
  return { feedId: FEED, needed: false, readingCounts: true, diverging: false, waitNotedAt: 0n, divergentSince: 0n, ...over };
}

class Fake {
  guard: Address = GUARD;
  assets = new Map<Address, AssetState>([
    [WETH, state()],
    [USDC, state()],
  ]);
  guardRefuses = false;
  sent: string[] = [];

  /** The guard's rule: a silence may be noted while a step needs a counting
   *  reading, none counts, and no noted silence still stands. */
  private noteable(s: AssetState): boolean {
    return s.feedId !== NO_FEED && s.needed && !s.readingCounts && s.waitNotedAt === 0n;
  }

  readContract = async ({ address, functionName, args }: { address: Address; functionName: string; args?: readonly unknown[] }): Promise<unknown> => {
    if (address === DIAMOND && functionName === 'getPriceGuard') return this.guard;
    if (address !== GUARD) throw new Error(`read from unexpected ${address}`);
    if (this.guardRefuses) throw new ContractFunctionRevertedError({ abi: ABI, data: '0x', functionName });
    const s = this.assets.get(args?.[0] as Address);
    if (!s) throw new Error('unknown asset');
    switch (functionName) {
      case 'crossCheckState':
        return {
          feedId: s.feedId,
          needed: s.needed,
          readingCounts: s.readingCounts,
          diverging: s.diverging,
          muted: false,
          newestPublishTime: 0n,
          readingMaxAge: 60n,
          primaryUpdatedAt: NOW,
          primary: 2000n,
          reading: s.diverging ? 2300n : 2001n,
          deviationBps: s.diverging ? 1500n : 5n,
          waitNotedAt: s.waitNotedAt,
          waitOpensAt: 0n,
          waitClosesAt: 0n,
          waitOpen: false,
          waitNoteable: this.noteable(s),
        };
      case 'crossCheckDivergentSince':
        return s.divergentSince;
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };

  simulateContract = async ({ address, functionName, args }: { address: Address; functionName: string; args: readonly unknown[] }) => {
    if (address !== GUARD) throw new Error(`call to unexpected ${address}`);
    const s = this.assets.get(args[0] as Address)!;
    if (functionName === 'noteCrossCheckWait' && !this.noteable(s)) {
      throw new ContractFunctionRevertedError({ abi: ABI, data: '0x', functionName });
    }
    return { result: undefined };
  };

  private apply(functionName: string, asset: Address): void {
    const s = this.assets.get(asset)!;
    if (functionName === 'noteCrossCheckWait') s.waitNotedAt = NOW;
    if (functionName === 'noteCrossCheckDivergence') s.divergentSince = s.diverging ? (s.divergentSince || NOW) : 0n;
  }

  getChainId = async () => CHAIN;
  getBlock = async () => ({ number: 121n, timestamp: NOW });
  getTransactionCount = async () => 7;
  waitForTransactionReceipt = async (a: { hash: string }) => ({ status: 'success', logs: [], blockNumber: 121n, transactionHash: a.hash });

  deps(assets: Address[] = [WETH, USDC]): CrossCheckDeps {
    const client = this as unknown as PublicClient;
    return {
      client,
      sendDeadline: Number.POSITIVE_INFINITY,
      assets: async () => assets,
      context: () =>
        ({
          client,
          diamond: DIAMOND,
          chainId: CHAIN,
          notAfterMs: Number.POSITIVE_INFINITY,
          wallet: {
            account: { address: KEEPER },
            writeContract: async ({ address, functionName, args }: { address: Address; functionName: string; args: readonly unknown[] }) => {
              if (address !== GUARD) throw new Error(`send to unexpected ${address}`);
              this.sent.push(`${functionName}:${args[0] as string}`);
              this.apply(functionName, args[0] as Address);
              return `0x${'1'.repeat(64)}`;
            },
          },
        }) as unknown as KeeperContext,
    };
  }
}

function view(over: Partial<CrossCheckView> = {}): CrossCheckView {
  return toCrossCheckView({ feedId: FEED, ...over } as Record<string, unknown>);
}

describe('crossCheckReading rules', () => {
  it('notes a wait only when the guard says it may be noted', () => {
    expect(notesDue(view({ waitNoteable: true }), 0n).wait).toBe(true);
    expect(notesDue(view({ waitNoteable: false, needed: true }), 0n).wait).toBe(false);
  });

  it('notes a divergence only at its start and its end', () => {
    expect(notesDue(view({ diverging: true }), 0n).divergence).toBe('start');
    expect(notesDue(view({ diverging: true }), 5n).divergence).toBeNull();
    expect(notesDue(view({ diverging: false }), 5n).divergence).toBe('end');
    expect(notesDue(view({ diverging: false }), 0n).divergence).toBeNull();
  });

  it('notes nothing for an asset with no cross-check source', () => {
    expect(notesDue(view({ feedId: NO_FEED, waitNoteable: true, diverging: true }), 0n)).toEqual({ wait: false, divergence: null });
  });
});

describe('crossCheckReading run', () => {
  it('only reads while every source counts and agrees', async () => {
    const f = new Fake();
    const r = await noteOnce(CHAIN, DIAMOND, f.deps());
    expect(r.outcomes).toHaveLength(2);
    expect(f.sent).toEqual([]);
    expect(alertTexts(r)).toEqual([]);
    expect(describeReport(r)).toContain('noted=none');
  });

  it('announces a silent source once, and alerts', async () => {
    const f = new Fake();
    f.assets.set(WETH, state({ needed: true, readingCounts: false }));
    const r1 = await noteOnce(CHAIN, DIAMOND, f.deps());
    expect(f.sent).toEqual([`noteCrossCheckWait:${WETH}`]);
    expect(r1.outcomes.find((o) => o.asset === WETH)?.waitNoted).toBe(true);
    expect(alertTexts(r1).map((a) => a.key)).toEqual([`crossCheckWait:${CHAIN}:${WETH}`]);
    expect(describeReport(r1)).toContain(`wait(${WETH})`);

    const r2 = await noteOnce(CHAIN, DIAMOND, f.deps());
    expect(f.sent).toHaveLength(1);
    expect(alertTexts(r2)).toEqual([]);
  });

  it('records a divergence at its start and at its end, alerting while it lasts', async () => {
    const f = new Fake();
    f.assets.set(USDC, state({ diverging: true }));
    const r1 = await noteOnce(CHAIN, DIAMOND, f.deps());
    expect(f.sent).toEqual([`noteCrossCheckDivergence:${USDC}`]);
    const o1 = r1.outcomes.find((o) => o.asset === USDC)!;
    expect(o1.divergenceNoted).toBe('start');
    expect(o1.divergentSince).toBe(NOW);
    expect(alertTexts(r1)[0].key).toBe(`crossCheckDiverging:${CHAIN}:${USDC}`);

    const r2 = await noteOnce(CHAIN, DIAMOND, f.deps());
    expect(f.sent).toHaveLength(1);
    expect(alertTexts(r2)[0].text).toContain('differs from the primary by 1500 bps since');

    f.assets.get(USDC)!.diverging = false;
    const r3 = await noteOnce(CHAIN, DIAMOND, f.deps());
    expect(f.sent).toEqual([`noteCrossCheckDivergence:${USDC}`, `noteCrossCheckDivergence:${USDC}`]);
    expect(f.assets.get(USDC)!.divergentSince).toBe(0n);
    const end = alertTexts(r3)[0];
    expect(end.clear).toBe(`crossCheckDiverging:${CHAIN}:${USDC}`);
  });

  it('skips an asset with no source, and a guard that refuses the reads', async () => {
    const f = new Fake();
    f.assets.set(WETH, state({ feedId: NO_FEED, needed: true, readingCounts: false, diverging: true }));
    await noteOnce(CHAIN, DIAMOND, f.deps());
    expect(f.sent).toEqual([]);

    const g = new Fake();
    g.guardRefuses = true;
    const r = await noteOnce(CHAIN, DIAMOND, g.deps());
    expect(r.outcomes).toEqual([]);
    expect([...r.unread.values()][0]).toMatch(/refuses the cross-check reads/);
    expect(g.sent).toEqual([]);
  });

  it('skips a Diamond with no guard, and reads at most a run’s share of assets in rotation', async () => {
    const f = new Fake();
    f.guard = ZERO;
    const r = await noteOnce(CHAIN, DIAMOND, f.deps());
    expect(r.skipped).toMatch(/names no price guard/);

    const many = Array.from({ length: ASSETS_PER_RUN + 5 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}` as Address);
    const g = new Fake();
    for (const a of many) g.assets.set(a, state());
    const r2 = await noteOnce(CHAIN, DIAMOND, { ...g.deps(many), startAt: ASSETS_PER_RUN });
    expect(r2.outcomes).toHaveLength(ASSETS_PER_RUN);
    expect(r2.outcomes[0].asset).toBe(many[ASSETS_PER_RUN]);
    expect(r2.watched).toBe(many.length);
  });
});
