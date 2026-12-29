import { describe, expect, it } from 'vitest';
import { copy } from '../content/copy';
import { skipReasonText } from './BasketTopUpCard';

describe('basket top-up card: the plan’s skip reason', () => {
  it('states each reason the protocol names in words', () => {
    expect(skipReasonText(5)).toBe(copy.basketTopUp.skip.priceUnavailable);
    expect(skipReasonText(2)).toBe(copy.basketTopUp.skip.reserveEmpty);
    expect(skipReasonText(15)).toBe(copy.basketTopUp.skip.newlyHeld);
    expect(skipReasonText(16)).toBe(copy.basketTopUp.skip.onePriceSource);
  });

  it('states a reason it does not name as its code, never a guess', () => {
    expect(skipReasonText(99)).toBe(copy.basketTopUp.skip.other('99'));
    expect(skipReasonText(99)).toContain('99');
  });
});
