import { describe, expect, it } from 'vitest';
import { loanChangeOf } from './loanChangeNotification';

const made = { oldRateBps: '500', newRateBps: '450', oldStartTime: '1000', newStartTime: '1000', oldDurationDays: '30', newDurationDays: '45' };

describe('loanChangeOf', () => {
  it('states a longer term as the days added while the start stands', () => {
    expect(loanChangeOf({ kind: 'loan_terms_agreed', data: made })).toEqual({ kind: 'made', oldRateBps: 500, newRateBps: 450, addedDays: 15, newTerm: null });
    expect(loanChangeOf({ kind: 'loan_terms_agreed', data: { ...made, newDurationDays: '30' } })).toMatchObject({ addedDays: 0 });
  });
  it('states a term that started again by its days and its start, never as a difference', () => {
    expect(loanChangeOf({ kind: 'loan_extended', data: { ...made, newStartTime: '90000' } })).toMatchObject({
      addedDays: null,
      newTerm: { days: 45, from: 90000 },
    });
  });
  it('reads one side’s agreement', () => {
    expect(loanChangeOf({ kind: 'loan_change_proposed', data: { rateBps: '450', addedDays: '15', countsFrom: '80', until: '100' } })).toEqual({
      kind: 'proposed',
      rateBps: 450,
      addedDays: 15,
      countsFrom: 80,
      until: 100,
    });
  });
  it('states nothing from a row missing a figure, and nothing for another kind', () => {
    expect(loanChangeOf({ kind: 'loan_terms_agreed', data: { ...made, oldRateBps: undefined } })).toBeNull();
    expect(loanChangeOf({ kind: 'loan_change_proposed', data: null })).toBeNull();
    expect(loanChangeOf({ kind: 'loan_change_withdrawn', data: made })).toBeNull();
  });
});
