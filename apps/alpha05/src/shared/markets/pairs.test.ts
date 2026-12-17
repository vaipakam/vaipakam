import { describe, expect, it } from 'vitest';
import { byRate, headline, pairMarkets } from './pairs';

const lending = '0x00000000000000000000000000000000000000aa';
const collateral = '0x00000000000000000000000000000000000000bb';
const owner = '0x00000000000000000000000000000000000000cc';
const market = { lending, collateral, durationDays: 7, lenderOffers: 2, borrowerOffers: 1, bestAskBps: 600n, bestBidBps: 450n } as const;
const intent = {
  owner, lendingAsset: lending, collateralAsset: collateral, slot: 0, maxExposure: 800n, couldFill: 700n,
  minRateBps: 400n, maxInitLtvBps: 7000, maxDurationDays: 90, minFillAmount: 1n, requiresKeeperAuth: false,
  livePrincipal: 0n, lendUntil: 0n, acceptsProRata: true,
} as const;

describe('one market per directed pair', () => {
  it('combines terms across address casing and preserves direction and both rates', () => {
    const rows = pairMarkets([market, { ...market, lending: '0x00000000000000000000000000000000000000AA',
      durationDays: 30, bestAskBps: 500n, bestBidBps: 420n },
    { ...market, lending: collateral, collateral: lending, bestBidBps: 470n }], null);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ offers: 4, requests: 2, ask: 500n, bid: 450n, days: [7, 30] });
    expect(byRate(rows[0]!, rows[1]!, true)).toBeLessThan(0);
    expect(byRate(rows[0]!, rows[1]!, false)).toBeGreaterThan(0);
  });

  it('counts each funded owner once and excludes paused, restricted and own funds', () => {
    const funding = { at: 100n, pausedOwners: [], intents: [intent, { ...intent, slot: 1 }, { ...intent, slot: 2, requiresKeeperAuth: true, minRateBps: 1n }] };
    const [row] = pairMarkets([market], funding);
    expect(row!.standing).toMatchObject({ lenders: 1, largest: 700n });
    expect(headline(row!, true)).toBe(600n);
    const only = pairMarkets([], { ...funding, intents: [{ ...intent, minRateBps: 0n }] })[0]!;
    expect(headline(only, true)).toBeNull();
    expect(byRate(row!, only, true)).toBeLessThan(0);
    expect(headline(row!, false)).toBe(450n);
    expect(pairMarkets([], funding, owner)).toEqual([]);
    expect(pairMarkets([], { ...funding, pausedOwners: [owner] })).toEqual([]);
  });
});
