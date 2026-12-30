/**
 * pairRule.ts: "never" at each rule's edge, and no opinion one step inside it.
 */
import { describe, expect, it } from 'vitest';
import type { OfferLite } from '../src/matcher';
import { EXPIRY_MARGIN_SEC, LIFECYCLE_FLEX_PARTIAL_REPAY, LIFECYCLE_FLEX_PREPAY_LISTING, neverMatches } from '../src/pairRule';

const NOW = 1_800_000_000;
const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as `0x${string}`;

const base: OfferLite = {
  id: 1n, creator: A(1), offerType: 0, accepted: false, assetType: 0, collateralAssetType: 0,
  lendingAsset: A(10), collateralAsset: A(11), durationDays: 30n, amount: 100n, amountMax: 1000n,
  expiresAt: 0n, amountFilled: 0n, interestRateBps: 500n, interestRateBpsMax: 900n, fillMode: 0,
  useFullTermInterest: false, allowsPartialRepay: false, createdAt: 0n, termsSetAt: 0n,
  minLiquidationLtvBps: 0, maxLiqDiscountBps: 10_000, lifecycleFlex: 0, periodicInterestCadence: 0,
  allowsPrepayListing: false, refinanceTargetLoanId: 0n, collateralAmount: 2000n, collateralAmountMax: 2000n,
  collateralAmountFilled: 0n, collateralTokenId: 0n, collateralQuantity: 0n,
};
const L = (o: Partial<OfferLite> = {}): OfferLite => ({ ...base, ...o });
const B = (o: Partial<OfferLite> = {}): OfferLite => ({ ...base, id: 2n, creator: A(2), offerType: 1, ...o });
const why = (l: Partial<OfferLite>, b: Partial<OfferLite>) => neverMatches(L(l), B(b), NOW);

describe('neverMatches', () => {
  it('has no opinion on two offers that agree', () => {
    expect(why({}, {})).toBeNull();
  });

  it('sides, tags and wallets', () => {
    expect(why({ offerType: 1 }, {})).toBe('side');
    expect(why({}, { offerType: 0 })).toBe('side');
    expect(why({ refinanceTargetLoanId: 7n }, {})).toBe('refinanceTag');
    expect(why({}, { refinanceTargetLoanId: 7n }), "a borrower's refinance request can match").toBeNull();
    expect(why({ creator: A(0xab) }, { creator: A(0xab).toUpperCase().replace('0X', '0x') as `0x${string}` })).toBe('sameCreator');
  });

  it('assets', () => {
    expect(why({}, { lendingAsset: A(12) })).toBe('asset');
    expect(why({}, { collateralAsset: A(12) })).toBe('asset');
    expect(why({}, { collateralAssetType: 1 })).toBe('asset');
    expect(why({ assetType: 1 }, { assetType: 1 })).toBe('rental');
    const nft = { collateralAssetType: 1, collateralTokenId: 5n };
    expect(why(nft, nft)).toBeNull();
    expect(why(nft, { ...nft, collateralTokenId: 6n })).toBe('asset');
    expect(why({ ...nft, collateralQuantity: 1n }, { ...nft, collateralQuantity: 2n })).toBe('asset');
    expect(why({ collateralTokenId: 5n }, {}), 'a token id means nothing for an ERC-20').toBeNull();
  });

  it('an end time counts only after the margin', () => {
    expect(why({ expiresAt: BigInt(NOW - EXPIRY_MARGIN_SEC) }, {})).toBe('expired');
    expect(why({}, { expiresAt: BigInt(NOW - EXPIRY_MARGIN_SEC) })).toBe('expired');
    expect(why({ expiresAt: BigInt(NOW - EXPIRY_MARGIN_SEC + 1) }, {})).toBeNull();
  });

  it('terms and the loan options', () => {
    expect(why({}, { durationDays: 31n })).toBe('term');
    expect(why({}, { durationDays: 29n })).toBeNull();
    expect(why({}, { useFullTermInterest: true })).toBe('lifecycle');
    expect(why({}, { allowsPartialRepay: true })).toBe('lifecycle');
    expect(why({ lifecycleFlex: LIFECYCLE_FLEX_PARTIAL_REPAY }, { allowsPartialRepay: true })).toBeNull();
    expect(why({}, { allowsPrepayListing: true })).toBe('lifecycle');
    expect(why({ lifecycleFlex: LIFECYCLE_FLEX_PREPAY_LISTING }, { allowsPrepayListing: true })).toBeNull();
    expect(why({}, { periodicInterestCadence: 1 })).toBe('lifecycle');
  });

  it('amounts', () => {
    expect(why({ amount: 500n }, { amountMax: 499n })).toBe('amount');
    expect(why({ amount: 500n }, { amountMax: 500n })).toBeNull();
    expect(why({ amountFilled: 901n }, {})).toBe('amount');
    expect(why({ amountFilled: 900n }, {})).toBeNull();
  });

  it('all or nothing', () => {
    const aon = { fillMode: 1, amount: 1000n };
    expect(why(aon, {})).toBeNull();
    expect(why({ ...aon, amountMax: 2000n, amountFilled: 1n }, { amountMax: 2000n })).toBe('allOrNothing');
    expect(why({ ...aon, amount: 100n, amountMax: 100n }, { amount: 100n, fillMode: 1 })).toBeNull();
    expect(why({ ...aon, amount: 100n }, { amount: 101n })).toBe('allOrNothing');
  });

  it('rates', () => {
    expect(why({ interestRateBps: 901n, interestRateBpsMax: 1000n }, {})).toBe('rate');
    expect(why({ interestRateBps: 900n, interestRateBpsMax: 1000n }, {})).toBeNull();
    expect(why({}, { interestRateBps: 0n, interestRateBpsMax: 499n })).toBe('rate');
  });

  it('collateral for the smallest amount', () => {
    // 2000 * 100 / 1000 = 200 for the smallest fill.
    expect(why({}, { collateralAmount: 199n, collateralAmountMax: 0n })).toBe('collateral');
    expect(why({}, { collateralAmount: 200n, collateralAmountMax: 0n })).toBeNull();
    expect(why({}, { collateralAmount: 1n, collateralAmountMax: 300n, collateralAmountFilled: 101n })).toBe('collateral');
    expect(why({}, { collateralAmount: 1n, collateralAmountMax: 300n, collateralAmountFilled: 100n })).toBeNull();
  });

  it('a field an older Diamond does not return refuses nothing', () => {
    const none = {
      interestRateBps: undefined, periodicInterestCadence: undefined, allowsPrepayListing: undefined,
      refinanceTargetLoanId: undefined, collateralAmount: undefined, collateralAmountMax: undefined,
      collateralAmountFilled: undefined, collateralTokenId: undefined, collateralQuantity: undefined,
    };
    expect(why(none, none)).toBeNull();
    expect(why({}, none)).toBeNull();
    expect(why(none, {})).toBeNull();
  });
});
