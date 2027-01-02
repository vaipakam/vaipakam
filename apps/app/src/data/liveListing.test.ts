import { describe, expect, it } from 'vitest';
import type { ParallelListing } from '@vaipakam/lib/parallelListing';
import { copy } from '../content/copy';
import { lifecycleRows, ZERO_HASH, type LifecycleTerms } from '../contracts/acceptReview';
import { formatDateTime } from '../lib/format';
import { listingText } from './liveListing';

const t = copy.acceptTerms;
const USDC = { symbol: 'USDC', decimals: 6 };
const listed = (over: Partial<Extract<ParallelListing, { kind: 'listed' }>> = {}): ParallelListing => ({
  kind: 'listed',
  price: 5_250_001n,
  priceAsset: `0x${'20'.repeat(20)}`,
  endsAt: 1_800_000_000n,
  fixedPrice: true,
  ...over,
});

describe('listingText', () => {
  it('states the exact price, the end and that a buyer may come first', () => {
    const text = listingText(listed(), USDC, 1_700_000_000);
    expect(text).toContain(t.listingPrice('5.250001 USDC'));
    expect(text).toContain(t.listingEnds(formatDateTime(1_800_000_000)));
    expect(text).toContain(t.listingBuyerFirst);
    expect(text).toContain(t.liveListing);
  });
  it('says an ended listing cannot be bought through', () => {
    const text = listingText(listed(), USDC, 1_800_000_000);
    expect(text).toContain(t.listingEnded(formatDateTime(1_800_000_000)));
    expect(text).not.toContain(t.listingBuyerFirst);
    expect(text).not.toContain(t.liveListing);
    expect(listingText({ kind: 'ended' }, null, 0)).toBe(t.listingNoLongerSells);
  });
  it('says when there is no end, an unknown kind, or an unreadable token', () => {
    expect(listingText(listed({ endsAt: null }), USDC, 0)).toContain(t.listingNoEnd);
    expect(listingText(listed({ fixedPrice: false }), USDC, 0)).toContain(t.listingPriceNotFixed('5.250001 USDC'));
    expect(listingText(listed(), null, 0)).toContain(t.listingPriceUnnamed);
    expect(listingText(listed(), undefined, 0)).toBe(t.listingChecking);
  });
  it('keeps a failed read apart from a missing record', () => {
    expect(listingText({ kind: 'unread' }, null, 0)).toBe(t.listingUnread);
    expect(listingText({ kind: 'not-found' }, null, 0)).toBe(t.listingNotFound);
  });
});

describe('the review row that names the listing', () => {
  const terms = { parallelSaleOrderHash: `0x${'ab'.repeat(32)}`, refinanceTargetLoanId: 0n, linkedLoanId: 0n } as unknown as LifecycleTerms;
  const value = (l: LifecycleTerms, listing?: string) => lifecycleRows(l, listing).find((r) => r.label === t.liveListingLabel)?.value;
  it('carries what the listing says, and says so when it was not read', () => {
    expect(value(terms, 'Fixed price: 5 USDC.')).toBe('Fixed price: 5 USDC.');
    expect(value(terms)).toBe(t.listingUnread);
    expect(value({ ...terms, parallelSaleOrderHash: ZERO_HASH }, undefined)).toBeUndefined();
  });
});
