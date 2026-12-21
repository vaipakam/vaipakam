import { describe, expect, it } from 'vitest';
import { DAY_SECONDS, dueByDaysLeft, offerTermNow, offerTermView, termAtFill, termChangesAt } from './dueBy';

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
  it('names the second a dated term next shrinks, and nothing for an undated or spent one', () => {
    const dueBy = now + 7n * DAY_SECONDS + 100n;
    const at = termChangesAt(dueBy, now);
    expect(at).toBe(now + 101n);
    expect(dueByDaysLeft(dueBy, at! - 1n)).toBe(7n);
    expect(dueByDaysLeft(dueBy, at!)).toBe(6n);
    expect(termChangesAt(0n, now)).toBeNull();
    expect(termChangesAt(now + 10n, now)).toBeNull();
  });
  it('carries the term with the clock it was resolved at (Codex #4884 r2)', () => {
    const dueBy = Number(now + 3n * DAY_SECONDS);
    expect(offerTermView({ durationDays: 9, dueBy }, now)).toEqual({ termDays: 3, asOf: now, changesAt: now + 1n });
    expect(offerTermView({ durationDays: 9, dueBy: 0 }, now)).toEqual({ termDays: 9, asOf: now, changesAt: null });
  });
});

describe('a fractional clock (Codex #4884 r4)', () => {
  // A screen's clock is milliseconds / 1000: a fraction. Every rule floors it
  // once, at its entry, so a caller never converts it.
  const frac = 1_800_000_000.123;
  const whole = 1_800_000_000n;
  it('reads the term and the view at the whole second below', () => {
    const o = { durationDays: 0, dueBy: Number(whole + 7n * DAY_SECONDS) };
    expect(offerTermNow(o, frac)).toBe(7);
    expect(offerTermView(o, frac)).toEqual(offerTermView(o, whole));
    expect(offerTermView(o, frac).asOf).toBe(whole);
    expect(termAtFill(0n, whole + DAY_SECONDS, frac)).toBe(1n);
    expect(dueByDaysLeft(whole + DAY_SECONDS, frac)).toBe(1n);
    expect(termChangesAt(whole + 2n * DAY_SECONDS, frac)).toBe(termChangesAt(whole + 2n * DAY_SECONDS, whole));
  });
  it('a date exactly one day after the whole second is one day, not zero', () => {
    expect(dueByDaysLeft(whole + DAY_SECONDS, frac)).toBe(1n);
  });
  it('refuses a clock that is not a number', () => {
    expect(() => offerTermNow({ durationDays: 0, dueBy: 1 }, Number.NaN)).toThrow(RangeError);
  });
});
