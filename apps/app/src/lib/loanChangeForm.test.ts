import { describe, expect, it } from 'vitest';
import { standFits, typedTerms } from './loanChangeForm';

const t = (rate: string, days: string) => typedTerms({ rate, days }, 500n);

describe('typedTerms', () => {
  it('names a change from either field, exactly', () => {
    expect(t('5.25', '').terms).toEqual({ rateBps: 525n, addedDays: 0n });
    expect(t('', '30').terms).toEqual({ rateBps: 500n, addedDays: 30n });
    expect(t('0.07', '1').terms).toEqual({ rateBps: 7n, addedDays: 1n });
  });
  it('names none when both are empty or either is wrong', () => {
    expect(t('', '')).toEqual({ terms: null, rateError: null, daysError: false, daysShort: false });
    expect(t('5', '3')).toMatchObject({ terms: null, rateError: 'errRateSame' });
    expect(t('5.123', '').rateError).toBe('errRate');
    expect(t('0', '').rateError).toBe('errRate');
    expect(t('100.01', '').rateError).toBe('errRateHigh');
    expect(t('6', '1.5')).toMatchObject({ terms: null, daysError: true });
    expect(t('6', '0').daysError).toBe(true);
  });

  it('names no terms for a late loan until enough days are added, a rate alone included', () => {
    const late = (rate: string, days: string) => typedTerms({ rate, days }, 500n, 6n);
    expect(late('6', '')).toMatchObject({ terms: null, daysShort: true });
    expect(late('', '5')).toMatchObject({ terms: null, daysShort: true });
    expect(late('', '6')).toMatchObject({ terms: { rateBps: 500n, addedDays: 6n }, daysShort: false });
  });
});

describe('standFits', () => {
  it('leaves an agreement that waits some time to count', () => {
    expect(standFits(1, 0n)).toBe(true);
    expect(standFits(1, 86_400n)).toBe(false);
    expect(standFits(3, 86_400n)).toBe(true);
    expect(standFits(14, 14n * 86_400n)).toBe(false);
  });
});
