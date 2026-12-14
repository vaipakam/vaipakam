/**
 * #4226 — the live drives' copy of the opening fee rule is the app's rule:
 * every figure matches `src/lib/initiationFee.ts` over a grid of settings and
 * terms (inside the first period, at its end and past it).
 */
import { describe, expect, it } from 'vitest';

import * as app from '../../src/lib/initiationFee';
import { lifFeeOf, lifRateBpsUp, lifRateFraction, lifRatePercentText, lifTermsOf } from './initiationFeeRule.mjs';

const BOUNDS = [50, 7, 90, 200];
const SETTINGS = [
  [20, 30, 80, ...BOUNDS],
  [50, 7, 200, ...BOUNDS],
  [7, 90, 0, ...BOUNDS],
  [0, 30, 50, ...BOUNDS],
];
const TERMS = [0, 1, 7, 29, 30, 31, 60, 90, 180, 364, 365, 366, 730, 1000];
const AMOUNTS = [1n, 999n, 10n ** 18n, 5_000_000_000_000_000n];

describe('initiationFeeRule — the app rule, for the live drives', () => {
  for (const s of SETTINGS) {
    const terms = lifTermsOf(s);
    const appTerms = { firstPeriodBps: s[0], firstPeriodDays: s[1], yearlyBps: s[2] };
    it(`agrees with the app at ${s.join('/')}`, () => {
      for (const t of TERMS) {
        expect(lifRateFraction(terms, t)).toEqual(app.lifRateFraction(appTerms, t));
        expect(Number(lifRateBpsUp(terms, t))).toBe(app.lifRateBpsUp(appTerms, t));
        expect(lifRatePercentText(terms, t)).toBe(app.lifRatePercentText(appTerms, t));
        for (const a of AMOUNTS) expect(lifFeeOf(a, terms, t)).toBe(app.lifFeeOf(a, appTerms, t));
      }
    });
  }

  it('reads the tuple in output order and refuses another shape', () => {
    expect(lifTermsOf([20n, 30n, 80n, 50n, 7n, 90n, 200n])).toEqual({ firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 80n });
    expect(() => lifTermsOf(20n)).toThrow();
    expect(() => lifTermsOf([20n, 30n, 80n, 365n])).toThrow();
  });

  it('is by the day in the first period and adds the yearly rate past it', () => {
    const t = lifTermsOf([20, 30, 80, ...BOUNDS]);
    expect(lifRatePercentText(t, 15)).toBe('0.1');
    expect(lifRatePercentText(t, 30)).toBe('0.2');
    expect(lifRatePercentText(t, 395)).toBe('1');
    expect(lifFeeOf(10n ** 18n, t, 395)).toBe(10n ** 16n);
  });
});
