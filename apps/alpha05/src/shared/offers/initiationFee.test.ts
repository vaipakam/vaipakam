import { describe, expect, it } from 'vitest';
import { lifFeeOf, lifRateBpsUp, lifRateText, sameLifTerms } from './initiationFee';

// The protocol defaults (#4226): 0.2% for the first 30 days, by the day,
// then 0.8% a year added by the day.
const T = { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 80n, yearlyLimitBps: 300n };

describe('the initiation fee term rule', () => {
  it('is the first-period rate by the day, then adds the yearly rate by the day', () => {
    expect(lifFeeOf(1_000_000n, T, 15)).toBe(1_000n);
    expect(lifFeeOf(1_000_000n, T, 30)).toBe(2_000n);
    expect(lifFeeOf(1_000_000n, T, 31)).toBe(2_021n);
    expect(lifFeeOf(1_000_000n, T, 395)).toBe(10_000n);
  });

  it('never pays more than the yearly limit by the day', () => {
    const limited = { ...T, yearlyLimitBps: 73n };
    // 73 bps a year is 0.2 bps a day: below the first-period rate by the day.
    expect(lifFeeOf(1_000_000n, limited, 10)).toBe(200n);
    expect(lifFeeOf(1_000_000n, limited, 30)).toBe(600n);
    expect(lifRateBpsUp(limited, 30)).toBe(6n);
    // Exactly at the limit the formula's own rate stands.
    expect(lifFeeOf(1_000_000n, { ...T, firstPeriodBps: 6n, yearlyLimitBps: 73n }, 30)).toBe(600n);
  });

  it('rounds a cap and a shown rate up', () => {
    expect(lifRateBpsUp(T, 30)).toBe(20n);
    expect(lifRateBpsUp(T, 31)).toBe(21n);
    expect(lifRateText(T, 30)).toBe('0.2');
    expect(lifRateText(T, 200)).toBe('0.573');
  });

  it('compares two reads', () => {
    expect(sameLifTerms(T, { ...T })).toBe(true);
    expect(sameLifTerms(T, { ...T, firstPeriodDays: 31n })).toBe(false);
    expect(sameLifTerms(T, { ...T, yearlyLimitBps: 299n })).toBe(false);
  });
});
