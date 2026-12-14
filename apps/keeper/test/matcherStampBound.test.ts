/**
 * #4475 — the matcher leaves out a borrower's offer whose bound on the
 * opening stamp the collateral would miss now: its match would revert
 * `OpeningStampBelowBound`, so the keeper does not pay for the preview.
 */
import { describe, expect, it } from 'vitest';
import { stampMissesBound, type OfferLite, type OpeningStamp } from '../src/matcher';

function offer(offerType: 0 | 1, minLiquidationLtvBps: number, maxLiqDiscountBps: number): OfferLite {
  return { offerType, minLiquidationLtvBps, maxLiqDiscountBps } as unknown as OfferLite;
}

const stamp: OpeningStamp = { liquid: true, line: 8_500, discount: 300 };

describe('stampMissesBound', () => {
  it('keeps a borrower offer whose bound the stamp meets exactly', () => {
    expect(stampMissesBound(offer(1, 8_500, 300), stamp)).toBe(false);
  });
  it('drops a borrower offer whose line bound is one step above the stamp', () => {
    expect(stampMissesBound(offer(1, 8_501, 300), stamp)).toBe(true);
  });
  it('drops a borrower offer whose discount bound is one step below the stamp', () => {
    expect(stampMissesBound(offer(1, 8_500, 299), stamp)).toBe(true);
  });
  it('keeps a bound of none', () => {
    expect(stampMissesBound(offer(1, 0, 10_000), stamp)).toBe(false);
  });
  it('never drops a lender offer: its bound is not read', () => {
    expect(stampMissesBound(offer(0, 10_000, 0), stamp)).toBe(false);
  });
  it('keeps the offer when the collateral is not liquid (no stamp is taken)', () => {
    expect(stampMissesBound(offer(1, 10_000, 0), { ...stamp, liquid: false })).toBe(false);
  });
  it('keeps the offer when the stamp could not be read', () => {
    expect(stampMissesBound(offer(1, 10_000, 0), undefined)).toBe(false);
  });
});
