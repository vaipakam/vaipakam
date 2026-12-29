import { describe, expect, it } from 'vitest';
import type { IntentSummary } from '../offers/intents';
import type { BookRow } from '../offers/book';
import { personalRole, autoOrder, fitsOrder, pairQuery, postedOrder, urlPair } from './orders';

const lending = '0x1111111111111111111111111111111111111111';
const collateral = '0x2222222222222222222222222222222222222222';
const offer: BookRow = {
  lendingAsset: lending, collateralAsset: collateral, creator: lending, id: 1n,
  assetType: 0, collateralKind: 'single', collateralAssetType: 0, offerType: 0, durationDays: 30n, dueBy: 0n, interestRateBps: 750n,
  amount: 50n, amountMax: 200n, amountFilled: 40n, kind: 'plain', fillMode: 0,
  useFullTermInterest: false, expiresAt: 120n,
  collateralAmount: 123n, collateralAmountMax: 123n, collateralTokenId: 0n, collateralQuantity: 0n,
  moved: false, makerTerms: 'current', tokenId: 0n, quantity: 0n, prepayAsset: lending, interestRateBpsMax: 0n,
};

describe('individual listings', () => {
  it('includes transferred offers and distinguishes the current holder from the creator', () => {
    const row = postedOrder(offer, 100)!;
    expect(personalRole(row, collateral, new Set([offer.id]))).toBe('held');
    expect(personalRole(row, lending, new Set())).toBe('created');
    expect(personalRole(row, collateral, new Set([2n]))).toBeNull();
    expect(personalRole(row, undefined, new Set([offer.id]))).toBeNull();
  });

  it('keeps pair links scoped to a specific network and rejects invalid pairs', () => {
    const q = pairQuery({ lending, collateral }, 84532, false, '2027-01-02');
    expect(q.get('date')).toBe('2027-01-02');
    expect(q.get('side')).toBe('lend');
    expect(urlPair(q, 84532)).toEqual({ lending, collateral });
    expect(urlPair(q, 1)).toBeUndefined();
    q.set('lending', collateral);
    expect(urlPair(q, 84532)).toBeUndefined();
    q.set('lending', 'invalid');
    expect(urlPair(q, 84532)).toBeUndefined();
  });

  it('compares remaining capacity and terms on opposite sides', () => {
    const ask = postedOrder(offer, 100)!;
    expect(ask.amount).toBe(160n);
    expect(fitsOrder(ask, 17, true, true)).toBe(true);
    expect(fitsOrder(ask, 31, false, false)).toBe(false);
    const request = postedOrder({ ...offer, offerType: 1, interestRateBpsMax: 850n }, 100)!;
    expect(request.rate).toBe(850n);
    expect(fitsOrder(request, 17, false, false)).toBe(false);
    expect(fitsOrder(request, 31, false, false)).toBe(true);
    expect(fitsOrder({ ...ask, partial: undefined }, null, false, true)).toBe(false);
    expect(fitsOrder(postedOrder({ ...offer, useFullTermInterest: true }, 100)!, 17, false, false)).toBe(false);
    expect(postedOrder(offer, 120)).toBeNull();
    expect(postedOrder({ ...offer, amountFilled: 200n }, 100)).toBeNull();
    expect(postedOrder({ ...offer, moved: true }, 100)).toBeNull();
  });

  it('limits individual instructions by both the shared funds and their remaining exposure', () => {
    const slot: IntentSummary = { slot: 0, maxInitLtvBps: 6000, requiresKeeperAuth: false, lendingAsset: lending, collateralAsset: collateral, owner: lending, maxDurationDays: 30,
      minFillAmount: 10n, maxExposure: 500n, couldFill: 200n, livePrincipal: 350n, lendUntil: 864000n,
      acceptsProRata: true, minRateBps: 100n };
    expect(autoOrder(slot, 86400n)).toMatchObject({ days: 9, amount: 150n, kind: 'auto' });
    const full = autoOrder({ ...slot, acceptsProRata: false, lendUntil: 0n }, 86400n)!;
    expect(fitsOrder(full, 10, false, false)).toBe(true);
    expect(fitsOrder(full, 10, true, false)).toBe(false);
    expect(fitsOrder(full, 30, false, false)).toBe(true);
    expect(fitsOrder(full, 31, false, false)).toBe(false);
    expect(autoOrder(slot, 864000n)).toBeNull();
    expect(autoOrder({ ...slot, couldFill: 9n }, 86400n)).toBeNull();
  });
});
