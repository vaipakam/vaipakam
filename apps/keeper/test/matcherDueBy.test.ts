/**
 * #4734 — a borrower request may name a due-by date instead of a term; each
 * fill takes the whole days left to the date (`LibDueBy`). The matcher's
 * pre-filters read that term, over a clock slack, and the intent pass scopes
 * the new `IntentError.DueByTooClose` to the borrower.
 */
import { describe, expect, it } from 'vitest';
import { DUE_BY_CLOCK_SLACK_SEC, dueByDaysLeft, termWindow } from '../src/dueBy';
import {
  INTENT_ERR_DUE_BY_TOO_CLOSE,
  INTENT_ERR_TAKEOVER_OFFER,
  borrowerFitsIntent,
  fillTerms,
  intentRefusalScope,
  liftOffer,
  termsFit,
  type LenderIntentSummary,
  type OfferLite,
} from '../src/matcher';

const DAY = 86_400n;
const NOW = 1_800_000_000n;
const LEND = '0x00000000000000000000000000000000000000c1';
const COLL = '0x00000000000000000000000000000000000000c2';

function raw(over: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 2n, creator: '0x0000000000000000000000000000000000000102', offerType: 1, accepted: false,
    assetType: 0, collateralAssetType: 0, lendingAsset: LEND, collateralAsset: COLL, durationDays: 0n,
    amount: 100n, amountMax: 100n, amountFilled: 0n, interestRateBpsMax: 1000n, fillMode: 0,
    useFullTermInterest: false, allowsPartialRepay: false, createdAt: 0n, termsSetAt: 0n,
    ...over,
  };
}

function lender(durationDays: bigint, useFullTermInterest: boolean): OfferLite {
  return liftOffer(raw({ id: 1n, creator: '0x0000000000000000000000000000000000000101', offerType: 0, durationDays, useFullTermInterest }), NOW);
}

const intent: LenderIntentSummary = {
  owner: '0x0000000000000000000000000000000000000abc', lendingAsset: LEND, collateralAsset: COLL, slot: 0,
  maxExposure: 1000n, minRateBps: 100n, maxInitLtvBps: 7000, maxDurationDays: 10, minFillAmount: 1n,
  requiresKeeperAuth: false, livePrincipal: 0n, couldFill: 1000n, lendUntil: 0n, acceptsProRata: true,
};

describe('the due-by term (LibDueBy)', () => {
  it('counts whole days left, rounded down, zero past the date', () => {
    expect(dueByDaysLeft(NOW + 10n * DAY + 5n, NOW)).toBe(10n);
    expect(dueByDaysLeft(NOW + DAY - 1n, NOW)).toBe(0n);
    expect(dueByDaysLeft(NOW, NOW)).toBe(0n);
  });
  it('gives a window over the clock slack, and an offer without a date keeps its term', () => {
    expect(termWindow({ durationDays: 30n }, NOW)).toEqual({ lo: 30n, hi: 30n });
    // 10 days and 100 s left: a block 300 s later sees 9, one 300 s earlier sees 10.
    expect(termWindow({ durationDays: 12n, dueBy: NOW + 10n * DAY + 100n }, NOW)).toEqual({ lo: 9n, hi: 10n });
    expect(DUE_BY_CLOCK_SLACK_SEC).toBe(300n);
  });
});

describe('liftOffer reads the due-by date', () => {
  it('an offer from a Diamond without the field has no date and its own term', () => {
    const o = liftOffer(raw({ durationDays: 30n }), NOW);
    expect(o.dueBy).toBeUndefined();
    expect(fillTerms(o)).toEqual({ lo: 30n, hi: 30n });
  });
  it('the stored term of a due-by request is ignored: the days left decide', () => {
    const o = liftOffer(raw({ durationDays: 20n, dueBy: NOW + 7n * DAY + 3_600n }), NOW);
    expect(o.dueBy).toBe(NOW + 7n * DAY + 3_600n);
    expect(fillTerms(o)).toEqual({ lo: 7n, hi: 7n });
  });
  it('a request with less than one whole day left can take no fill', () => {
    expect(fillTerms(liftOffer(raw({ dueBy: NOW + DAY - 1_000n }), NOW))).toBeNull();
    // At the day boundary the window still holds a one-day fill.
    expect(fillTerms(liftOffer(raw({ dueBy: NOW + DAY + 100n }), NOW))).toEqual({ lo: 1n, hi: 1n });
  });
});

describe('termsFit with a due-by request', () => {
  const b = (dueIn: bigint, full = false) => liftOffer(raw({ dueBy: NOW + dueIn, useFullTermInterest: full }), NOW);
  it('fits a lender whose term equals the days left, not the stored creation term', () => {
    expect(termsFit(lender(7n, true), liftOffer(raw({ durationDays: 20n, dueBy: NOW + 7n * DAY + 3_600n, useFullTermInterest: true }), NOW))).toBe(true);
    expect(termsFit(lender(20n, true), liftOffer(raw({ durationDays: 20n, dueBy: NOW + 7n * DAY + 3_600n, useFullTermInterest: true }), NOW))).toBe(false);
  });
  it('near a day boundary either term in the window fits', () => {
    expect(termsFit(lender(9n, true), b(10n * DAY + 100n, true))).toBe(true);
    expect(termsFit(lender(10n, true), b(10n * DAY + 100n, true))).toBe(true);
    expect(termsFit(lender(11n, true), b(10n * DAY + 100n, true))).toBe(false);
  });
  it('a pro-rata pair fits a longer lender term', () => {
    expect(termsFit(lender(30n, false), b(7n * DAY + 3_600n))).toBe(true);
    expect(termsFit(lender(5n, false), b(7n * DAY + 3_600n))).toBe(false);
  });
  it('a request too close to its date fits nothing', () => {
    expect(termsFit(lender(1n, false), b(DAY - 1_000n))).toBe(false);
  });
});

describe('borrowerFitsIntent with a due-by request', () => {
  it('reads the days left against the slot longest term', () => {
    expect(borrowerFitsIntent(intent, liftOffer(raw({ durationDays: 30n, dueBy: NOW + 8n * DAY + 3_600n }), NOW))).toBe(true);
    expect(borrowerFitsIntent(intent, liftOffer(raw({ durationDays: 3n, dueBy: NOW + 12n * DAY + 3_600n }), NOW))).toBe(false);
  });
  it('a request too close to its date is passed over', () => {
    expect(borrowerFitsIntent(intent, liftOffer(raw({ dueBy: NOW + DAY - 1_000n }), NOW))).toBe(false);
  });
});

describe('IntentError.DueByTooClose', () => {
  it('is ordinal 31, appended after TakeoverOffer, and scoped to the borrower', () => {
    expect(INTENT_ERR_TAKEOVER_OFFER).toBe(30);
    expect(INTENT_ERR_DUE_BY_TOO_CLOSE).toBe(31);
    expect(intentRefusalScope(INTENT_ERR_DUE_BY_TOO_CLOSE)).toBe('borrower');
  });
});
