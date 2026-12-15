import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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

// The one vector set the contract's LibBasketMath test reads too, so the
// twin and the contract are held to the same figures.
const VECTORS = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../contracts/test/vectors/basket-value.json', import.meta.url)), 'utf8'),
) as {
  count: number;
  vectors: {
    name: string;
    shareBps: number;
    values: string[];
    tiers: number[];
    capsBps: number[];
    linesBps: number[];
    tierOrder: number[];
    tierParts: string[];
    tierCounted: string[];
    power: string;
    uncapped: string;
    coverable: string;
  }[];
};

describe('valueBasket: borrowing power (shared vectors)', () => {
  it('reads every vector in the set', () => {
    expect(VECTORS.vectors.length).toBe(VECTORS.count);
    expect(VECTORS.count).toBeGreaterThan(0);
  });

  for (const v of VECTORS.vectors) {
    it(v.name, () => {
      const legs: BasketLegInput[] = v.values.map((value, i) => ({
        asset: `0x${(i + 1).toString(16).padStart(40, '0')}`,
        value: BigInt(value),
        price: 'vouched',
        tier: v.tiers[i],
        openingCapBps: v.capsBps[i],
        liquidationLineBps: v.linesBps[i],
      }));
      const r = valueBasket(legs, WAD, v.shareBps);
      expect(r.borrowingPower).toEqual({ known: true, value: BigInt(v.power) });
      expect(r.uncapped).toEqual({ known: true, value: BigInt(v.uncapped) });
      expect(r.coverable).toEqual({ known: true, value: BigInt(v.coverable) });
      expect(r.tiers).toEqual({
        known: true,
        value: v.tierOrder.map((tier, j) => ({
          tier,
          part: BigInt(v.tierParts[j]),
          counted: BigInt(v.tierCounted[j]),
        })),
      });
      expect(r.weakestLimitBinds).toEqual({
        known: true,
        value: v.tierCounted.some((c, j) => BigInt(c) < BigInt(v.tierParts[j])),
      });
    });
  }

  it('counts a thinner tier against the deeper tiers, not the whole (Codex example)', () => {
    // 100 / 1,000 / 2,000 at 65% / 60% / 50%, W 50%: the deep tier counts
    // 65; the middle tier at most 65; the thin tier at most 130. 260, not
    // the 1,330 a weakest-tier-only limit gives.
    const r = valueBasket([{ ...deep, value: E(100) }, { ...middle, value: E(1000) }, thin], E(1));
    expect(r.borrowingPower).toEqual({ known: true, value: E(260) });
    expect(r.weakestLimitBinds).toEqual({ known: true, value: true });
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
