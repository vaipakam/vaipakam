import { describe, expect, it } from 'vitest';
import { DAY_SECONDS, dueByDaysLeft, offerTermNow, termAtFill } from './dueBy';

describe('dueBy (#4734)', () => {
  const now = 1_800_000_000n;
  it('counts whole days left, rounded down, 0 once under a day', () => {
    expect(dueByDaysLeft(now + 10n * DAY_SECONDS + 5n, now)).toBe(10n);
    expect(dueByDaysLeft(now + DAY_SECONDS - 1n, now)).toBe(0n);
    expect(dueByDaysLeft(now - 1n, now)).toBe(0n);
  });
  it('keeps the stored term on an undated offer', () => {
    expect(termAtFill(30n, 0n, now)).toBe(30n);
    expect(offerTermNow({ durationDays: 30, dueBy: null }, now)).toBe(30);
  });
  it('reads a dated offer from its date, not the stored term', () => {
    expect(termAtFill(0n, now + 7n * DAY_SECONDS, now)).toBe(7n);
    expect(offerTermNow({ durationDays: 12, dueBy: Number(now + 7n * DAY_SECONDS) }, now)).toBe(7);
  });
});
