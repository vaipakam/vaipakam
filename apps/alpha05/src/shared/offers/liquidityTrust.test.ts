import { describe, expect, it } from 'vitest';
import { freshRankings, liquidityTrustFrom, rankShown, RANK_FRESH_SECONDS, shownSources, tierSize } from './liquidityTrust';
import type { AssetRankings } from './trust';

const M = 1_000_000n;
const bundle = [true, 200n, 1800n, 300n, 5_000n * M, 10_000n * M, 100_000n * M, 1_000_000n * M];

describe('liquidityTrustFrom', () => {
  it('states the measurement behind the tier', () => {
    const t = liquidityTrustFrom(2, 3, bundle, 0);
    expect(t).toMatchObject({ tier: 2, confidence: 3, effective: 2, slippageBps: 200, floorSize: 5_000n });
    expect(t.tierSizes).toEqual([10_000n, 100_000n, 1_000_000n]);
    expect(tierSize(t)).toBe(100_000n);
  });
  it('uses the lower of the measured and confirmed tiers', () => {
    expect(liquidityTrustFrom(3, 1, bundle, 0).effective).toBe(1);
    expect(liquidityTrustFrom(3, 0, bundle, 0).effective).toBe(1);
  });
  it('reads tier 0 as not liquid whatever the confidence, bounded by the tier 1 size', () => {
    // Tier 0 is the floor probe OR the tier 1 probe failing; the protocol
    // does not say which, so the size is the upper bound of the two.
    const t = liquidityTrustFrom(0, 3, bundle, 0);
    expect(t.effective).toBe(0);
    expect(tierSize(t)).toBe(10_000n);
  });
  it('refuses a tier outside the protocol range', () => {
    expect(() => liquidityTrustFrom(4, 1, bundle, 0)).toThrow(/outside 0 to 3/);
    expect(() => liquidityTrustFrom(-1, 1, bundle, 0)).toThrow();
    expect(() => liquidityTrustFrom(1, 4, bundle, 0)).toThrow(/confidence/);
    expect(() => liquidityTrustFrom(1.5, 1, bundle, 0)).toThrow();
  });
  it('keeps the liquidity answer apart from the tier', () => {
    expect(liquidityTrustFrom(0, 1, bundle, 0).liquid).toBe(true);
    expect(liquidityTrustFrom(0, 1, bundle, 1).liquid).toBe(false);
    expect(() => liquidityTrustFrom(0, 1, bundle, 2)).toThrow(/status/);
  });
  it('carries whether the tier-based loan limits are on', () => {
    expect(liquidityTrustFrom(1, 1, bundle, 0).tiersEnabled).toBe(true);
    expect(liquidityTrustFrom(1, 1, [false, ...bundle.slice(1)], 0).tiersEnabled).toBe(false);
  });
  it('refuses settings it cannot read', () => {
    expect(() => liquidityTrustFrom(1, 1, [true, 200n], 0)).toThrow(/settings/);
  });
});

const NOW = 1_800_000_000;
const rankings = (cgAt: number | null, cpAt: number | null): AssetRankings => ({
  chainId: 84532,
  sources: { cg: { listFetchedAt: cgAt, lastRun: null }, cp: { listFetchedAt: cpAt, lastRun: null } },
  byAddress: new Map([
    ['0xa', { cg: { rank: 5, name: 'A', symbol: 'A' }, cp: { rank: 7, name: 'A', symbol: 'A' } }],
    ['0xb', { cp: { rank: 40, name: 'B', symbol: 'B' } }],
  ]),
});

describe('rank freshness', () => {
  it('shows a list up to two days old, and never a missing one', () => {
    expect(rankShown({ listFetchedAt: NOW - RANK_FRESH_SECONDS, lastRun: null }, NOW)).toBe(true);
    expect(rankShown({ listFetchedAt: NOW - RANK_FRESH_SECONDS - 1, lastRun: null }, NOW)).toBe(false);
    expect(rankShown({ listFetchedAt: null, lastRun: null }, NOW)).toBe(false);
  });
  it('keeps only fresh sources, dropping addresses left with none', () => {
    const r = rankings(NOW - 60, NOW - RANK_FRESH_SECONDS - 60);
    expect(shownSources(r.sources, NOW)).toEqual(['cg']);
    const f = freshRankings(r, NOW)!;
    expect(f.sources.cp.listFetchedAt).toBeNull();
    expect(f.byAddress.get('0xa')).toEqual({ cg: { rank: 5, name: 'A', symbol: 'A' } });
    expect(f.byAddress.has('0xb')).toBe(false);
  });
  it('says nothing when no list is fresh', () => {
    expect(freshRankings(rankings(null, NOW - RANK_FRESH_SECONDS - 1), NOW)).toBeNull();
  });
});
