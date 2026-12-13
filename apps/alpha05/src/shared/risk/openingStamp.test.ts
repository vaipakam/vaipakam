import { describe, expect, it } from 'vitest';
import { boundFromStamp, NO_STAMP_BOUND, sameStamp, stampApplies, stampRows } from './openingStamp';

/** A copy stand-in: the key, with any values after it, so a test reads
 *  which line was chosen and what it was given. */
const copy = {
  text: (k: string) => k,
  format: (k: string, v: Record<string, string>) => `${k} ${Object.values(v).join(' ')}`,
};

describe('#4475 — the opening stamp and its bound', () => {
  it('signs exactly the stamp the review read, and none without one', () => {
    expect(boundFromStamp({ lineBps: 8_000, discountBps: 300 })).toEqual({ minLiquidationLtvBps: 8_000, maxLiqDiscountBps: 300 });
    // A closed discounted sale is signed as a discount of none.
    expect(boundFromStamp({ lineBps: 7_500, discountBps: 0 })).toEqual({ minLiquidationLtvBps: 7_500, maxLiqDiscountBps: 0 });
    expect(boundFromStamp(null)).toEqual(NO_STAMP_BOUND);
    expect(NO_STAMP_BOUND).toEqual({ minLiquidationLtvBps: 0, maxLiqDiscountBps: 10_000 });
  });

  it('applies to collateral that may be priced, not to collateral with no price', () => {
    expect(stampApplies('liquid')).toBe(true);
    expect(stampApplies('distrusted')).toBe(true);
    expect(stampApplies('illiquid')).toBe(false);
  });

  it('tells a moved stamp from the same one', () => {
    expect(sameStamp({ lineBps: 8_000, discountBps: 300 }, { lineBps: 8_000, discountBps: 300 })).toBe(true);
    expect(sameStamp({ lineBps: 8_000, discountBps: 300 }, { lineBps: 7_500, discountBps: 300 })).toBe(false);
    expect(sameStamp({ lineBps: 8_000, discountBps: 300 }, { lineBps: 8_000, discountBps: 400 })).toBe(false);
    expect(sameStamp(null, null)).toBe(true);
    expect(sameStamp(null, { lineBps: 8_000, discountBps: 0 })).toBe(false);
  });

  it('states both figures in plain words, each binding', () => {
    const rows = stampRows('liquid', { lineBps: 8_000, discountBps: 350 }, copy);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.binding)).toBe(true);
    const texts = rows.map((r) => (r.value.kind === 'text' ? r.value.text : ''));
    expect(texts[0]).toBe('openingStamp.line 80');
    expect(texts[1]).toBe('openingStamp.discount 3.5');
  });

  it('says a closed discounted sale stays closed, and that no-price collateral carries neither', () => {
    const closed = stampRows('liquid', { lineBps: 8_000, discountBps: 0 }, copy);
    expect(closed[1]!.value).toEqual({ kind: 'text', text: copy.text('openingStamp.discountNone') });
    const none = stampRows('illiquid', null, copy);
    expect(none).toHaveLength(1);
    expect(none[0]!.value).toEqual({ kind: 'text', text: copy.text('openingStamp.notLiquid') });
  });
});
