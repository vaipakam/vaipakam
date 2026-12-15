import { describe, expect, it } from 'vitest';
import {
  type BasketLegInput,
  legOpeningCapBps,
  valueBasket,
  WAD,
} from './basketValue';

const E = (n: number) => BigInt(n) * WAD;

// Worked figures from the design's default tier settings: deepest cap 65% /
// line 90%, middle 60% / 85%, thinnest 50% / 80%. Tier rank 2 is the deepest.
const deep: BasketLegInput = {
  asset: '0x0000000000000000000000000000000000000001',
  value: E(1000),
  price: 'vouched',
  tier: 2,
  openingCapBps: 6_500,
  liquidationLineBps: 9_000,
};
const middle: BasketLegInput = {
  asset: '0x0000000000000000000000000000000000000002',
  value: E(500),
  price: 'vouched',
  tier: 1,
  openingCapBps: 6_000,
  liquidationLineBps: 8_500,
};
const thin: BasketLegInput = {
  asset: '0x0000000000000000000000000000000000000003',
  value: E(2000),
  price: 'vouched',
  tier: 0,
  openingCapBps: 5_000,
  liquidationLineBps: 8_000,
};

describe('legOpeningCapBps', () => {
  it('is the tier cap when the lender names none', () => {
    expect(legOpeningCapBps(6_000, 0)).toBe(6_000);
  });
  it('is the lower of the tier cap and the lender cap', () => {
    expect(legOpeningCapBps(6_000, 5_500)).toBe(5_500);
    expect(legOpeningCapBps(6_000, 7_000)).toBe(6_000);
  });
  it('refuses a figure outside 0 to 10000 bps', () => {
    expect(() => legOpeningCapBps(10_001, 0)).toThrow(RangeError);
    expect(() => legOpeningCapBps(6_000, -1)).toThrow(RangeError);
  });
});

describe('valueBasket: borrowing power', () => {
  it('limits the weakest tier to W of the whole (three tiers, W 50%)', () => {
    const v = valueBasket([deep, middle, thin], E(1500));
    // S = 650 + 300 = 950; T = 1000; room = 950 x 0.5 / 0.5 = 950.
    expect(v.strong).toEqual({ known: true, value: E(950) });
    expect(v.weakest).toEqual({ known: true, value: E(1000) });
    expect(v.borrowingPower).toEqual({ known: true, value: E(1900) });
    expect(v.weakestLimitBinds).toEqual({ known: true, value: true });
    expect(v.legs.map((l) => l.weakest)).toEqual([false, false, true]);
  });

  it('takes the weakest tier whole when it is under the limit', () => {
    const small = { ...thin, value: E(400) };
    const v = valueBasket([deep, small], E(1));
    // S = 650; T = 200; room = 650.
    expect(v.borrowingPower).toEqual({ known: true, value: E(850) });
    expect(v.weakestLimitBinds).toEqual({ known: true, value: false });
  });

  it('does not apply the limit when every leg is in one tier', () => {
    const a = { ...middle, value: E(1000) };
    const b = { ...middle, asset: '0x0000000000000000000000000000000000000004' };
    const v = valueBasket([a, b], E(1));
    expect(v.borrowingPower).toEqual({ known: true, value: E(900) });
    expect(v.weakest).toEqual({ known: true, value: 0n });
    expect(v.weakestLimitBinds).toEqual({ known: true, value: false });
    expect(v.legs.every((l) => !l.weakest)).toBe(true);
  });

  it('floors at the W bound (W 25%)', () => {
    const v = valueBasket([deep, middle, thin], E(1500), 2_500);
    // room = 950 x 2500 / 7500 = 316.666..., floored in wei.
    expect(v.borrowingPower).toEqual({ known: true, value: 1_266_666_666_666_666_666_666n });
  });

  it('floors each leg at the cap', () => {
    const odd = { ...deep, value: 3n };
    const v = valueBasket([odd, { ...thin, value: 3n }], 1n);
    // 3 x 0.65 = 1.95 -> 1; 3 x 0.5 = 1.5 -> 1; room = 1.
    expect(v.legs.map((l) => l.capped)).toEqual([1n, 1n]);
    expect(v.borrowingPower).toEqual({ known: true, value: 2n });
  });
});

describe('valueBasket: health factor', () => {
  it('sums each leg at its own line and ignores the weakest-leg limit', () => {
    const v = valueBasket([deep, middle, thin], E(1500));
    // 900 + 425 + 1600 = 2925; / 1500 = 1.95.
    expect(v.coverable).toEqual({ known: true, value: E(2925) });
    expect(v.healthFactor).toEqual({ known: true, value: 1_950_000_000_000_000_000n });
  });

  it('states no health factor without debt', () => {
    const v = valueBasket([deep, middle], 0n);
    expect(v.healthFactor).toEqual({ known: false, reason: 'no-debt', legs: [] });
    expect(v.borrowingPower.known).toBe(true);
  });
});

describe('valueBasket: prices', () => {
  it('never reads a leg without a vouched price as zero', () => {
    const v = valueBasket([deep, { ...middle, price: 'unvouched' }, { ...thin, price: 'none' }], E(1500));
    const unknown = { known: false, reason: 'price-not-vouched', legs: [middle.asset, thin.asset] };
    expect(v.borrowingPower).toEqual(unknown);
    expect(v.healthFactor).toEqual(unknown);
    expect(v.coverable).toEqual(unknown);
    expect(v.legs).toEqual([]);
  });
});

describe('valueBasket: shape', () => {
  it('refuses fewer than two or more than three legs', () => {
    expect(() => valueBasket([deep], E(1))).toThrow(/2 to 3 legs/);
    const fourth = { ...thin, asset: '0x0000000000000000000000000000000000000005' };
    expect(() => valueBasket([deep, middle, thin, fourth], E(1))).toThrow(/2 to 3 legs/);
  });
  it('refuses the same asset twice, whatever its case', () => {
    const lower = { ...deep, asset: '0x000000000000000000000000000000000000000a' };
    const upper = { ...thin, asset: '0x000000000000000000000000000000000000000A' };
    expect(() => valueBasket([lower, upper], E(1))).toThrow(/twice/);
  });
  it('refuses a weakest-leg share outside 25% to 75%', () => {
    expect(() => valueBasket([deep, thin], E(1), 2_499)).toThrow(/weakest-leg share/);
    expect(() => valueBasket([deep, thin], E(1), 7_501)).toThrow(/weakest-leg share/);
  });
  it('refuses a negative debt or value', () => {
    expect(() => valueBasket([deep, thin], -1n)).toThrow(/debt/);
    expect(() => valueBasket([{ ...deep, value: -1n }, thin], E(1))).toThrow(/negative/);
  });
});
