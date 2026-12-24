import { describe, expect, it } from 'vitest';
import { BORROWER, LENDER, offer } from '../offers/testOffer';
import { DUE_BY_MIN_OPEN_SECONDS, dueByEnd, dueByPlan, dueByRepost, latestDue, postedDueDate, requestRest } from './dueBy';

/** Local-time seconds, so the tests hold in any time zone. */
const at = (y: number, m: number, d: number, h = 0, min = 0, s = 0) => BigInt(Math.floor(new Date(y, m - 1, d, h, min, s).getTime() / 1000));
const DAY = 86_400n;

describe('dueByEnd', () => {
  it('is the last second of the local day', () => {
    expect(dueByEnd('2027-03-10')).toBe(at(2027, 3, 10, 23, 59, 59));
  });
  it('refuses a malformed or non-existent day', () => {
    expect(dueByEnd('2027-3-10')).toBeNull();
    expect(dueByEnd('2027-02-30')).toBeNull();
    expect(dueByEnd('')).toBeNull();
  });
});

describe('dueByPlan', () => {
  it('turns a date into whole days left and an expiry inside a day', () => {
    const now = at(2027, 3, 1, 10, 0, 0);
    const p = dueByPlan('2027-03-10', now, 365);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.durationDays).toBe(9);
    expect(p.dueBy).toBe(at(2027, 3, 10, 23, 59, 59));
    expect(p.expiresAt).toBe(p.dueBy - 9n * DAY);
    expect(p.expiresAt > now).toBe(true);
    expect(p.expiresAt - now <= DAY).toBe(true);
  });

  it('keeps every part due by the date: a take one second before the expiry is due before the end', () => {
    const now = at(2027, 3, 1, 22, 0, 0);
    const p = dueByPlan('2027-03-31', now, 365);
    if (!p.ok) throw new Error('expected a plan');
    const lastTake = p.expiresAt - 1n;
    expect(lastTake + BigInt(p.durationDays) * DAY <= p.dueBy).toBe(true);
  });

  it('shortens the term by a day rather than post a request that lapses within minutes', () => {
    // 23:55: the end of the 9-day term would leave under the minimum open.
    const now = at(2027, 3, 1, 23, 55, 0);
    const p = dueByPlan('2027-03-10', now, 365);
    if (!p.ok) throw new Error('expected a plan');
    expect(p.durationDays).toBe(8);
    expect(p.expiresAt - now >= DUE_BY_MIN_OPEN_SECONDS).toBe(true);
  });

  it('refuses a date with less than a whole day left', () => {
    expect(dueByPlan('2027-03-01', at(2027, 3, 1, 9), 365)).toEqual({ ok: false, error: 'soon' });
    expect(dueByPlan('2027-02-20', at(2027, 3, 1, 9), 365)).toEqual({ ok: false, error: 'soon' });
  });

  it('refuses a date beyond the longest open term rather than shorten it silently', () => {
    expect(dueByPlan('2027-06-01', at(2027, 3, 1, 9), 30)).toEqual({ ok: false, error: 'high' });
  });

  it('names an empty or malformed date', () => {
    expect(dueByPlan('', at(2027, 3, 1), 365)).toEqual({ ok: false, error: 'empty' });
    expect(dueByPlan('10/03/2027', at(2027, 3, 1), 365)).toEqual({ ok: false, error: 'invalid' });
  });

  it('gives the same date on the next day fewer days and a later expiry', () => {
    const first = dueByPlan('2027-03-10', at(2027, 3, 1, 10), 365);
    const next = dueByPlan('2027-03-10', at(2027, 3, 2, 10), 365);
    if (!first.ok || !next.ok) throw new Error('expected plans');
    expect(next.durationDays).toBe(first.durationDays - 1);
    expect(next.dueBy).toBe(first.dueBy);
    expect(next.expiresAt).toBe(first.expiresAt + DAY);
  });
});

describe('latestDue and postedDueDate', () => {
  it('reads the date a request carries itself, whatever its stored term and expiry say', () => {
    const own = dueByEnd('2027-03-10')!;
    for (const stored of [
      { expiresAt: 0n, durationDays: 30n, dueBy: own },
      { expiresAt: own - 2n * DAY, durationDays: 30n, dueBy: own },
    ]) {
      expect(latestDue(stored)).toBe(own);
      expect(postedDueDate(stored)).toEqual({ date: '2027-03-10', cutoff: own, shifted: false });
    }
  });

  it('reads the date back from a request posted by date', () => {
    const p = dueByPlan('2027-03-10', at(2027, 3, 1, 10), 365);
    if (!p.ok) throw new Error('expected a plan');
    const stored = { expiresAt: p.expiresAt, durationDays: BigInt(p.durationDays), dueBy: 0n };
    expect(latestDue(stored)).toBe(p.dueBy);
    expect(postedDueDate(stored)).toEqual({ date: '2027-03-10', cutoff: p.dueBy, shifted: false });
  });

  it('reads a request posted in another time zone as the last day here that ends by its cutoff', () => {
    // Posted where the day ends five hours before the reader's: its cutoff
    // falls at 18:59:59 on the 10th here, so the 10th here would run past it.
    const cutoff = at(2027, 3, 10, 23, 59, 59) - 5n * 3600n;
    const stored = { expiresAt: cutoff - 9n * DAY, durationDays: 9n, dueBy: 0n };
    expect(postedDueDate(stored)).toEqual({ date: '2027-03-09', cutoff, shifted: true });
    // Five hours later than the reader's: the 10th here ends before it.
    const later = at(2027, 3, 10, 23, 59, 59) + 5n * 3600n;
    expect(postedDueDate({ expiresAt: later - 9n * DAY, durationDays: 9n, dueBy: 0n })).toEqual({ date: '2027-03-10', cutoff: later, shifted: true });
  });

  it('steps back a calendar day, not 24 hours, on a day with a clock change', () => {
    // 2027-11-07 is a 25-hour day where clocks fall back (run under
    // TZ=America/New_York to see it); the day before must still be the 6th.
    const cutoff = dueByEnd('2027-11-07')! - 5n * 3600n;
    const stored = { expiresAt: cutoff - 9n * DAY, durationDays: 9n, dueBy: 0n };
    expect(postedDueDate(stored)).toEqual({ date: '2027-11-06', cutoff, shifted: true });
  });

  it('reads no date from a request with its own term and expiry, or one that never lapses', () => {
    expect(postedDueDate({ expiresAt: at(2027, 3, 8, 10, 30), durationDays: 30n, dueBy: 0n })).toBeNull();
    expect(postedDueDate({ expiresAt: 0n, durationDays: 30n, dueBy: 0n })).toBeNull();
    expect(latestDue({ expiresAt: 0n, durationDays: 30n, dueBy: 0n })).toBeNull();
  });
});

describe('requestRest', () => {
  it('is the amount no lender took and the collateral the request still commits', () => {
    expect(requestRest({ amountMax: 1000n, amountFilled: 400n, collateralAmountMax: 1500n, collateralAmountFilled: 700n })).toEqual({ amount: 600n, collateral: 800n });
  });
  it('is nothing for a request taken whole', () => {
    expect(requestRest({ amountMax: 1000n, amountFilled: 1000n, collateralAmountMax: 1500n, collateralAmountFilled: 1500n })).toBeNull();
  });
});

describe('dueByRepost', () => {
  const plan = dueByPlan('2027-03-10', at(2027, 3, 1, 10), 365);
  if (!plan.ok) throw new Error('expected a plan');
  const lapsed = offer({
    creator: BORROWER,
    offerType: 1,
    amount: 1000n,
    amountMax: 1000n,
    amountFilled: 250n,
    collateralAmount: 2000n,
    collateralAmountMax: 2000n,
    collateralAmountFilled: 500n,
    interestRateBps: 700n,
    interestRateBpsMax: 700n,
    durationDays: BigInt(plan.durationDays),
    expiresAt: plan.expiresAt,
    useFullTermInterest: false,
    allowsPartialRepay: true,
  });
  const dec = { lending: 0, collateral: 0 };

  it('fills the form with the rest, the same date and the same terms', () => {
    const r = dueByRepost(lapsed, BORROWER, at(2027, 3, 2, 9), dec);
    expect(r).not.toBeNull();
    expect(r!.date).toBe('2027-03-10');
    expect(r!.shifted).toBe(false);
    expect(r!.rest).toEqual({ amount: 750n, collateral: 1500n });
    expect(r!.input).toMatchObject({ amount: '750', collateral: '1500', rate: '7', termByDate: true, dueDate: '2027-03-10', fullTerm: false, allowsPartialRepay: true, customTerm: false });
  });

  it('keeps a partly filled request taking parts in the parts it allowed', () => {
    const ranged = { ...lapsed, amount: 100n, amountMax: 1000n, amountFilled: 250n, collateralAmount: 200n, collateralAmountFilled: 500n, interestRateBps: 500n, fillMode: 0 };
    const r = dueByRepost(ranged, BORROWER, at(2027, 3, 2, 9), dec);
    expect(r!.input).toMatchObject({ ranged: true, amount: '100', amountMax: '750', collateral: '1500', collateralFloor: '200', rate: '7', rateOther: '5', fillMode: 'partial' });
    // A rest smaller than the least part is one amount.
    const small = dueByRepost({ ...ranged, amountFilled: 950n }, BORROWER, at(2027, 3, 2, 9), dec);
    expect(small!.input).toMatchObject({ ranged: false, amount: '50' });
    // A floor above what the request still commits: no part could be taken, so one amount.
    const highFloor = dueByRepost({ ...ranged, amountFilled: 600n, collateralAmount: 1000n, collateralAmountFilled: 1200n }, BORROWER, at(2027, 3, 2, 9), dec);
    expect(highFloor!.input).toMatchObject({ ranged: false, amount: '400', collateral: '800' });
    // All-or-none never had parts.
    expect(dueByRepost({ ...ranged, fillMode: 1 }, BORROWER, at(2027, 3, 2, 9), dec)!.input.ranged).toBe(false);
  });

  it('is offered only to the creator', () => {
    expect(dueByRepost(lapsed, LENDER, at(2027, 3, 2, 9), dec)).toBeNull();
    expect(dueByRepost(lapsed, null, at(2027, 3, 2, 9), dec)).toBeNull();
  });

  it('is not offered once the date has less than a whole day left', () => {
    expect(dueByRepost(lapsed, BORROWER, at(2027, 3, 10, 1), dec)).toBeNull();
  });

  it('is not offered for a request with its own term and expiry, a lender offer, or nothing left', () => {
    expect(dueByRepost({ ...lapsed, expiresAt: lapsed.expiresAt + 600n }, BORROWER, at(2027, 3, 2, 9), dec)).toBeNull();
    expect(dueByRepost({ ...lapsed, offerType: 0 }, BORROWER, at(2027, 3, 2, 9), dec)).toBeNull();
    expect(dueByRepost({ ...lapsed, amountFilled: 1000n }, BORROWER, at(2027, 3, 2, 9), dec)).toBeNull();
  });
});
