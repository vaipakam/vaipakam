import { describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { OFFER_TYPE_LENDER } from '../positions/model';
import type { SingleOffer } from './acceptTerms';
import type { OfferState } from './reads';

const DIAMOND = '0x7777777777777777777777777777777777777777' as const;
const ZERO = '0x0000000000000000000000000000000000000000' as const;

function offer(id: bigint, over: Partial<SingleOffer> = {}): SingleOffer {
  return {
    id,
    positionTokenId: 0n,
    creator: '0x1111111111111111111111111111111111111111',
    offerType: OFFER_TYPE_LENDER,
    assetType: 0,
    collateralKind: 'single',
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
    dueBy: 0n,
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
    createdAt: 0n,
    accepted: false,
    creatorFull: false,
    ...over,
  };
}

const offers = new Map<bigint, SingleOffer>();
const states = new Map<bigint, OfferState>();
/** The block each read asked for, by reader. */
const blocks: { offer: (bigint | undefined)[]; state: (bigint | undefined)[] } = { offer: [], state: [] };
vi.mock('./reads', () => ({
  readOffer: async (_c: unknown, _d: unknown, id: bigint, at?: { blockNumber: bigint }) => {
    blocks.offer.push(at?.blockNumber);
    const o = offers.get(id);
    if (!o) throw new Error('unreadable');
    return o;
  },
  readOfferState: async (_c: unknown, _d: unknown, id: bigint, at?: { blockNumber: bigint }) => {
    blocks.state.push(at?.blockNumber);
    return states.get(id) ?? 'open';
  },
}));

const { chainBookRow } = await import('./chainBook');
const { bookFingerprint, checkRow, indexDisagreement, readBookChecks, readingFor } = await import('./bookCheck');

/** The index's row for an offer the chain stores as `o`. */
const indexRow = (o: SingleOffer) => ({ ...chainBookRow(o), kind: 'plain' as const, moved: false, makerTerms: 'current' as const });

describe('index disagreement (#4427 item 6)', () => {
  it('compares a rental fee\u2019s payment asset', () => {
    const filed = indexRow(offer(7n));
    const chain = offer(7n, { prepayAsset: '0x5555555555555555555555555555555555555555' });
    expect(indexDisagreement(filed, { stored: chain, state: 'open' })).toEqual(['amount']);
  });

  it('the check key changes when the index files new terms for the same offer', () => {
    const before = bookFingerprint([indexRow(offer(8n))]);
    const after = bookFingerprint([indexRow(offer(8n, { interestRateBps: 900n, interestRateBpsMax: 900n }))]);
    expect(after).not.toEqual(before);
    expect(bookFingerprint([indexRow(offer(8n))])).toEqual(before);
  });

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
    // What only the index knows is kept; the Terms standing was the index's
    // creator's, so with another creator it is unknown.
    expect(c.row.makerTerms).toBe('unknown');
    expect(c.row.moved).toBe(false);
    expect(c.chainState).toBeNull();
  });

  it('keeps an offer the chain no longer holds open, with the chain’s state', () => {
    const filed = indexRow(offer(3n));
    const c = checkRow(filed, { stored: offer(3n), state: 'cancelled' });
    expect(c.disagrees).toEqual(['state']);
    expect(c.chainState).toBe('cancelled');
  });

  it('keeps the index row for an offer the chain has deleted, marking only its state', () => {
    const filed = indexRow(offer(5n));
    // A cancelled offer reads back as a zeroed record.
    const c = checkRow(filed, { stored: offer(0n, { creator: ZERO, amount: 0n, amountMax: 0n }), state: 'cancelled' });
    expect(c.row).toBe(filed);
    expect(c.disagrees).toEqual(['state']);
    expect(c.chainState).toBe('cancelled');
  });

  it('does not carry the index’s Terms standing to a different creator', () => {
    const filed = indexRow(offer(6n));
    const c = checkRow(filed, { stored: offer(6n, { creator: '0x4444444444444444444444444444444444444444' }), state: 'open' });
    expect(c.disagrees).toEqual(['creator']);
    expect(c.row.makerTerms).toBe('unknown');
  });

  it('compares which NFT is lent and which NFT is pledged, not only the amounts', () => {
    const o = offer(7n);
    const filed = indexRow(o);
    expect(indexDisagreement(filed, { stored: { ...o, tokenId: o.tokenId + 1n }, state: 'open' })).toEqual(['amount']);
    expect(indexDisagreement(filed, { stored: { ...o, quantity: o.quantity + 1n }, state: 'open' })).toEqual(['amount']);
    expect(indexDisagreement(filed, { stored: { ...o, assetType: o.assetType + 1 }, state: 'open' })).toEqual(['amount']);
    expect(indexDisagreement(filed, { stored: { ...o, lendingAsset: '0x5555555555555555555555555555555555555555' }, state: 'open' })).toEqual(['amount']);
    expect(indexDisagreement(filed, { stored: { ...o, collateralTokenId: o.collateralTokenId + 1n }, state: 'open' })).toEqual(['collateral']);
    expect(indexDisagreement(filed, { stored: { ...o, collateralQuantity: o.collateralQuantity + 1n }, state: 'open' })).toEqual(['collateral']);
    expect(indexDisagreement(filed, { stored: { ...o, collateralAssetType: o.collateralAssetType + 1 }, state: 'open' })).toEqual(['collateral']);
  });

  it('a row not read yet is pending, never shown as agreeing', () => {
    const filed = indexRow(offer(4n));
    expect(checkRow(filed, undefined)).toEqual({ row: filed, status: 'pending', disagrees: [], chainState: null });
    expect(checkRow(filed, { stored: offer(4n), state: 'open' }).status).toBe('checked');
  });

  it('a row whose read failed says it is unchecked, even where an earlier read disagreed', () => {
    const filed = indexRow(offer(9n));
    // An earlier poll found the chain's rate different...
    expect(checkRow(filed, { stored: offer(9n, { interestRateBps: 700n, interestRateBpsMax: 700n }), state: 'open' }).disagrees).toEqual(['rate']);
    // ...and this poll's read failed: the index's figures are shown as unchecked, not as agreement.
    expect(checkRow(filed, null)).toEqual({ row: filed, status: 'unread', disagrees: [], chainState: null });
  });

  it('a failed refresh marks rows unread even where an older answer is kept', () => {
    const data = new Map([['3', { stored: offer(3n), state: 'open' as const }]]);
    expect(readingFor({ data, state: 'ready', error: null }, 3n)).toEqual({ stored: offer(3n), state: 'open' });
    expect(readingFor({ data, state: 'ready', error: 'rpc down' }, 3n)).toBeNull();
    expect(readingFor({ data: null, state: 'failed', error: 'rpc down' }, 3n)).toBeNull();
    expect(readingFor({ data: null, state: 'reading', error: null }, 3n)).toBeUndefined();
    expect(readingFor({ data, state: 'ready', error: null }, 4n)).toBeNull();
  });

  it('reads each offer and its state, entering what could not be read as unread', async () => {
    offers.set(5n, offer(5n));
    states.set(5n, 'accepted');
    blocks.offer.length = 0;
    blocks.state.length = 0;
    const client = { getBlockNumber: async () => 77n } as unknown as PublicClient;
    const out = await readBookChecks(client, DIAMOND, [5n, 6n]);
    expect([...out.keys()].sort()).toEqual(['5', '6']);
    expect(out.get('5')?.state).toBe('accepted');
    expect(out.get('6')).toBeNull();
    // Terms and state are read at one block, never across a cancellation.
    expect([...blocks.offer, ...blocks.state]).toEqual([77n, 77n, 77n, 77n]);
  });
});

describe('collateral of several assets', () => {
  const { collateralKind: _k, collateralAsset: _a, collateralAssetType: _t, collateralAmount: _m, collateralAmountMax: _x, collateralAmountFilled: _f, collateralTokenId: _i, collateralQuantity: _q, ...base } = offer(7n, { offerType: OFFER_TYPE_LENDER === 0 ? 1 : 0 });
  const A = '0x3333333333333333333333333333333333333333' as const;
  const B = '0x4444444444444444444444444444444444444444' as const;
  const basket = (amount: bigint) => ({ ...base, collateralKind: 'basket' as const, legs: [{ asset: A, amount, lenderCapBps: 0 }, { asset: B, amount: 40n, lenderCapBps: 0 }] });
  const filed = (o: ReturnType<typeof basket>) => ({ ...chainBookRow(o), kind: 'plain' as const, moved: false, makerTerms: 'current' as const });
  it('compares every asset and its amount', () => {
    expect(checkRow(filed(basket(30n)), { stored: basket(30n), state: 'open' })).toMatchObject({ status: 'checked', disagrees: [] });
    expect(checkRow(filed(basket(30n)), { stored: basket(31n), state: 'open' }).disagrees).toEqual(['collateral']);
  });
  it('fills in the assets the index could not read', () => {
    const row = { ...filed(basket(30n)), legs: null } as ReturnType<typeof filed>;
    expect(checkRow(row, { stored: basket(30n), state: 'open' })).toMatchObject({ status: 'checked', disagrees: [], row: { legs: [{ amount: 30n }, { amount: 40n }] } });
  });
  it('is unread, never agreeing, when the chain could not say', () => {
    expect(checkRow(filed(basket(30n)), { stored: { ...base, collateralKind: 'unread' }, state: 'open' }).status).toBe('unread');
  });
});
