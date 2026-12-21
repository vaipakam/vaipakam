import { describe, expect, it } from 'vitest';
import { dueByDaysLeft, offerTermNow, termAtFill } from './dueBy';

const DAY = 86_400n;
const NOW = 1_790_000_000n;

describe('#4734 due-by term', () => {
  it('counts whole days left, rounded down, as LibDueBy does', () => {
    expect(dueByDaysLeft(NOW + 10n * DAY + 3_599n, NOW)).toBe(10n);
    expect(dueByDaysLeft(NOW + DAY - 1n, NOW)).toBe(0n);
    expect(dueByDaysLeft(NOW - 1n, NOW)).toBe(0n);
  });

  it('binds the stored term when the offer names no date', () => {
    expect(termAtFill(30n, 0n, NOW)).toBe(30n);
  });

  it('binds the days left to the date, never the stored term, on a dated request', () => {
    expect(termAtFill(14n, NOW + 9n * DAY, NOW)).toBe(9n);
  });

  it('shows an indexed offer at its term now; an unread date shows the stored term', () => {
    expect(offerTermNow({ durationDays: 14, dueBy: Number(NOW + 9n * DAY) }, NOW)).toBe(9);
    expect(offerTermNow({ durationDays: 14, dueBy: 0 }, NOW)).toBe(14);
    expect(offerTermNow({ durationDays: 14, dueBy: null }, NOW)).toBe(14);
  });
});
