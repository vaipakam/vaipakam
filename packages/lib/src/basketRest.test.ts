import { describe, expect, it } from 'vitest';
import { basketSlicesFromRest, pairBasketRest } from './basketRest';

const A = '0x00000000000000000000000000000000000000aa';
const B = '0x00000000000000000000000000000000000000bb';
const leg = (asset: `0x${string}`, amount: bigint) => ({ asset, amount });

describe('basketSlicesFromRest', () => {
  it('is each leg less its rest, by position, empty shares left out', () => {
    expect(basketSlicesFromRest([leg(A, 100n), leg(B, 4n)], [leg(A, 40n), leg(B, 4n)])).toEqual([leg(A, 60n)]);
  });

  it('is unknown when the reads do not agree', () => {
    const legs = [leg(A, 100n), leg(B, 4n)];
    expect(basketSlicesFromRest(legs, [leg(A, 0n)])).toBeNull();
    expect(basketSlicesFromRest(legs, [leg(B, 0n), leg(A, 0n)])).toBeNull();
    expect(basketSlicesFromRest(legs, [leg(A, 101n), leg(B, 0n)])).toBeNull();
    expect(basketSlicesFromRest(legs, null)).toBeNull();
  });

  it('pairs the rest lists only when they are the same length', () => {
    expect(pairBasketRest([A, B], [1n, 2n])).toEqual([leg(A, 1n), leg(B, 2n)]);
    expect(pairBasketRest([A, B], [1n])).toBeNull();
    expect(pairBasketRest([A], [1n, 2n])).toBeNull();
  });
});
