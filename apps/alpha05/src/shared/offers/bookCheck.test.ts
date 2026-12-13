import { describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { OFFER_TYPE_LENDER } from '../positions/model';
import type { StoredOffer } from './acceptTerms';
import type { OfferState } from './reads';

const DIAMOND = '0x7777777777777777777777777777777777777777' as const;
const ZERO = '0x0000000000000000000000000000000000000000' as const;

function offer(id: bigint, over: Partial<StoredOffer> = {}): StoredOffer {
  return {
    id,
    creator: '0x1111111111111111111111111111111111111111',
    offerType: OFFER_TYPE_LENDER,
    assetType: 0,
    collateralAssetType: 0,
    lendingAsset: '0x2222222222222222222222222222222222222222',
    collateralAsset: '0x3333333333333333333333333333333333333333',
    amount: 100n,
    amountMax: 100n,
    amountFilled: 0n,
    interestRateBps: 500n,
    interestRateBpsMax: 500n,
    collateralAmount: 50n,
    collateralAmountMax: 80n,
    collateralAmountFilled: 0n,
    durationDays: 30n,
    tokenId: 0n,
    collateralTokenId: 0n,
    quantity: 0n,
    collateralQuantity: 0n,
    prepayAsset: ZERO,
    useFullTermInterest: false,
    allowsPartialRepay: false,
    allowsPrepayListing: false,
    allowsParallelSale: false,
    refinanceTargetLoanId: 0n,
    parallelSaleOrderHash: '0x00',
    periodicInterestCadence: 0,
    fillMode: 0,
    lifecycleFlex: 0,
    expiresAt: 0n,
    accepted: false,
    creatorFull: false,
    ...over,
  };
}

const offers = new Map<bigint, StoredOffer>();
const states = new Map<bigint, OfferState>();
vi.mock('./reads', () => ({
  readOffer: async (_c: unknown, _d: unknown, id: bigint) => {
    const o = offers.get(id);
    if (!o) throw new Error('unreadable');
    return o;
  },
  readOfferState: async (_c: unknown, _d: unknown, id: bigint) => states.get(id) ?? 'open',
}));

const { chainBookRow } = await import('./chainBook');
const { checkRow, indexDisagreement, readBookChecks } = await import('./bookCheck');

/** The index's row for an offer the chain stores as `o`. */
const indexRow = (o: StoredOffer) => ({ ...chainBookRow(o), kind: 'plain' as const, moved: false, makerTerms: 'current' as const });

describe('index disagreement (#4427 item 6)', () => {
  it('finds no disagreement where the index and the chain agree', () => {
    const o = offer(1n);
    expect(indexDisagreement(indexRow(o), { stored: o, state: 'open' })).toEqual([]);
    // Expiry is lazy on chain; the book marks a lapsed offer from its expiry.
    expect(indexDisagreement(indexRow(o), { stored: o, state: 'expired' })).toEqual([]);
  });

  it('a disagreeing row shows the chain’s answer and the notice', () => {
    const chain = offer(2n, { amountFilled: 40n, creator: '0x4444444444444444444444444444444444444444', interestRateBps: 600n, interestRateBpsMax: 600n });
    const filed = indexRow(offer(2n));
    const c = checkRow(filed, { stored: chain, state: 'open' });
    expect(c.disagrees).toEqual(['creator', 'filled', 'rate']);
    // The chain's figures, never the index's.
    expect(c.row.amountFilled).toBe(40n);
    expect(c.row.creator).toBe('0x4444444444444444444444444444444444444444');
    expect(c.row.interestRateBps).toBe(600n);
    // What only the index knows is kept.
    expect(c.row.makerTerms).toBe('current');
    expect(c.row.moved).toBe(false);
    expect(c.chainState).toBeNull();
  });

  it('keeps an offer the chain no longer holds open, with the chain’s state', () => {
    const filed = indexRow(offer(3n));
    const c = checkRow(filed, { stored: offer(3n), state: 'cancelled' });
    expect(c.disagrees).toEqual(['state']);
    expect(c.chainState).toBe('cancelled');
  });

  it('leaves an unread row as the index filed it, claiming nothing', () => {
    const filed = indexRow(offer(4n));
    expect(checkRow(filed, undefined)).toEqual({ row: filed, disagrees: [], chainState: null });
  });

  it('reads each offer and its state, leaving out what could not be read', async () => {
    offers.set(5n, offer(5n));
    states.set(5n, 'accepted');
    const out = await readBookChecks({} as PublicClient, DIAMOND, [5n, 6n]);
    expect([...out.keys()]).toEqual(['5']);
    expect(out.get('5')?.state).toBe('accepted');
  });
});
