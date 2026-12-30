import { describe, expect, it } from 'vitest';
import {
  formatLifRate,
  lifFeeOf,
  lifRateBpsDown,
  lifRateBpsUp,
  lifRatePercentText,
  sameLifTerms,
} from './initiationFee';

// The contract defaults (#4226): 0.2% for a 30-day first period, by the
// day, then 0.8% a year by the day after it.
const T = { firstPeriodBps: 20, firstPeriodDays: 30, yearlyBps: 80, yearlyLimitBps: 10_000 };

describe('the opening fee rule (mirrors LibInitiationFee)', () => {
  it('charges the first-period rate by the day', () => {
    expect(lifFeeOf(1_000_000n, T, 1)).toBe(66n); // 0.2% / 30, rounded down
    expect(lifFeeOf(1_000_000n, T, 15)).toBe(1_000n);
    expect(lifFeeOf(1_000_000n, T, 30)).toBe(2_000n);
    expect(formatLifRate(T, 30)).toBe('0.2%');
    expect(lifRateBpsDown(T, 1)).toBe(0);
    expect(lifRateBpsUp(T, 1)).toBe(1);
  });

  it('adds the yearly rate by the day after the first period, with no step', () => {
    // 31 days: (20·365 + 80·1) / 365 = 20.219… bps.
    expect(lifRateBpsDown(T, 31)).toBe(20);
    expect(lifRateBpsUp(T, 31)).toBe(21);
    expect(lifFeeOf(1_000_000n, T, 31)).toBe(2_021n);
    expect(lifRatePercentText(T, 31)).toBe('0.203');
    // 395 days: 0.2% + 0.8% = 1%.
    expect(lifFeeOf(1_000_000n, T, 395)).toBe(10_000n);
    expect(formatLifRate(T, 395)).toBe('1%');
  });

  it('never charges above the yearly limit by the day', () => {
    // At 100 bps a year the 30-day rate would be 20 bps; the limit gives
    // 100 × 30 / 365 = 8.219… bps.
    const L = { ...T, yearlyLimitBps: 100 };
    expect(lifFeeOf(1_000_000n, L, 30)).toBe(821n);
    expect(lifRateBpsUp(L, 30)).toBe(9);
    // 200 days: 57.26 bps by the formula, 54.79… by the limit.
    expect(lifRateBpsDown(L, 200)).toBe(54);
    // Past the point where the two meet, the formula stands.
    expect(lifFeeOf(1_000_000n, L, 395)).toBe(10_000n);
    expect(lifFeeOf(1_000_000n, { ...T, yearlyLimitBps: 0 }, 30)).toBe(0n);
  });

  it('takes a zero rate as a setting', () => {
    const Z = { firstPeriodBps: 0, firstPeriodDays: 30, yearlyBps: 0, yearlyLimitBps: 10_000 };
    expect(lifFeeOf(1_000_000n, Z, 30)).toBe(0n);
    expect(lifFeeOf(1_000_000n, Z, 4_000)).toBe(0n);
  });

  it('rounds the displayed rate up so it is never below the rate charged', () => {
    // 200 days: (20·365 + 80·170) / 365 = 57.260… bps → "0.573%".
    expect(formatLifRate(T, 200)).toBe('0.573%');
  });

  it('compares two reads, and an unread side never matches', () => {
    expect(sameLifTerms(T, { ...T })).toBe(true);
    expect(sameLifTerms(T, { ...T, yearlyBps: 60 })).toBe(false);
    expect(sameLifTerms(T, { ...T, yearlyLimitBps: 90 })).toBe(false);
    expect(sameLifTerms(null, T)).toBe(false);
  });
});
