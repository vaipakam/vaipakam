import { describe, expect, it } from 'vitest';
import { RANK_FRESH_SEC, rankLines, readLiquidityTiers, tierStatement } from './assetTrust';

const A = '0x00000000000000000000000000000000000000aA';
const NOW = 1_800_000_000;

describe('tierStatement (#4077)', () => {
  it('states tier 0 as a depth reading', () => {
    expect(tierStatement({ onChain: 0, confidence: 1, effective: 0 })).toEqual({ kind: 'tierZero' });
  });
  it('states a token with no proven tier as held by the cap, not as a depth reading (#4083)', () => {
    expect(tierStatement({ onChain: 2, confidence: 0, effective: 0 })).toEqual({
      kind: 'tier',
      tier: 0,
      heldBy: { measured: 2, confirmed: 0 },
    });
  });
  it('states the applied tier, and why when the confidence check holds it lower', () => {
    expect(tierStatement({ onChain: 3, confidence: 3, effective: 3 })).toEqual({ kind: 'tier', tier: 3, heldBy: null });
    expect(tierStatement({ onChain: 3, confidence: 1, effective: 1 })).toEqual({
      kind: 'tier',
      tier: 1,
      heldBy: { measured: 3, confirmed: 1 },
    });
  });
});

describe('readLiquidityTiers', () => {
  it('reads the three tiers', async () => {
    const answers: Record<string, number> = { getLiquidityTier: 2, confidenceCap: 1, getEffectiveLiquidityTier: 1 };
    expect(await readLiquidityTiers(async (fn) => answers[fn], A)).toEqual({ onChain: 2, confidence: 1, effective: 1 });
  });
  it('throws on a failed read, never reports a tier it does not have', async () => {
    await expect(
      readLiquidityTiers(async (fn) => {
        if (fn === 'confidenceCap') throw new Error('rpc');
        return 2;
      }, A),
    ).rejects.toThrow();
  });
});

const body = (cgAt: number | null, cpAt: number | null) => ({
  chainId: 1,
  sources: {
    cg: { listFetchedAt: cgAt, lastRun: null },
    cp: { listFetchedAt: cpAt, lastRun: null },
  },
  assets: [{ address: A.toLowerCase(), ranks: { cg: { rank: 12, name: 'X', symbol: 'X' }, cp: { rank: 15, name: 'X', symbol: 'X' } } }],
});

describe('rankLines', () => {
  it('gives one line per fresh source that ranks the address', () => {
    expect(rankLines(body(NOW - 3600, NOW - 7200), A, NOW)).toEqual([
      { source: 'cg', rank: 12, listedAt: NOW - 3600 },
      { source: 'cp', rank: 15, listedAt: NOW - 7200 },
    ]);
  });
  it('drops a stale or never-stored list', () => {
    expect(rankLines(body(NOW - RANK_FRESH_SEC - 1, null), A, NOW)).toEqual([]);
  });
  it('says nothing for an address no list ranks, or a malformed body', () => {
    expect(rankLines(body(NOW, NOW), '0x00000000000000000000000000000000000000bb', NOW)).toEqual([]);
    expect(rankLines(null, A, NOW)).toEqual([]);
    expect(rankLines({ error: 'unavailable' }, A, NOW)).toEqual([]);
  });
});
