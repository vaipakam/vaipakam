import { describe, expect, it } from 'vitest';
import { loanChangeLines } from './NotificationLoanChangeDetail';

describe('loanChangeLines', () => {
  it('states a change that was made: both rates, and the days added', () => {
    const l = loanChangeLines({ kind: 'made', oldRateBps: 500, newRateBps: 450, addedDays: 15, newTerm: null });
    expect(l).toEqual(['Rate: 5.00% to 4.50% a year', 'Days added to the due date: 15']);
  });
  it('says what did not change', () => {
    const l = loanChangeLines({ kind: 'made', oldRateBps: 500, newRateBps: 500, addedDays: 0, newTerm: null });
    expect(l).toEqual(['Rate: 5.00% a year, unchanged', 'Due date: unchanged']);
  });
  it('states a term that started again by its days and its start', () => {
    const l = loanChangeLines({ kind: 'made', oldRateBps: 500, newRateBps: 500, addedDays: null, newTerm: { days: 45, from: 1_790_000_000 } });
    expect(l[1]).toMatch(/^New term: 45 days, counted from .+/);
    expect(l).toHaveLength(2);
  });
  it('states one side’s terms with when they count and how long they can stand', () => {
    const l = loanChangeLines({ kind: 'proposed', rateBps: 450, addedDays: 0, countsFrom: 1_790_000_000, until: 1_790_100_000 });
    expect(l.slice(0, 2)).toEqual(['Rate: 4.50% a year', 'Due date: unchanged']);
    expect(l[2]).toMatch(/^The agreement counts from: /);
    expect(l[3]).toMatch(/^It can stand until: /);
  });
});
