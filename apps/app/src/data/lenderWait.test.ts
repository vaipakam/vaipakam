import { describe, expect, it } from 'vitest';
import { checkAutoLendShare, checkLenderWait, lenderWaitAskable, splitWaitSeconds } from './lenderWait';

const A = `0x${'a'.repeat(40)}`;
const B = `0x${'b'.repeat(40)}`;

const body = () => ({
  chainId: 84532,
  lendingAsset: A,
  collateralAsset: B,
  notice: 'past-facts-not-a-forecast',
  day: 20_000,
  asOf: 1_800_000_000,
  historyFrom: 0,
  rule: { minPosted: 10, counts: 'offers-posted-in-window', quantile: 'nearest-rank', excludes: [], books: [] },
  windows: [
    { windowDays: 30, state: 'shown', reason: null, posted: 10, filled: 4, cancelled: 3, expired: 2, open: 1,
      oneAddress: 0, lenders: 6, p25Sec: 60, medianSec: 120, p75Sec: 600 },
    { windowDays: 90, state: 'withheld', reason: 'not-enough-activity', posted: 3, filled: 1, cancelled: 0,
      expired: 0, open: 2, oneAddress: 1, lenders: 2, p25Sec: null, medianSec: null, p75Sec: null },
  ],
});

describe('lender wait read (#4145)', () => {
  it('passes a checked answer through', () => {
    const r = checkLenderWait(body(), 84532, A.toUpperCase().replace('0X', '0x'), B);
    expect(r.kind).toBe('answer');
  });

  it('states a malformed answer by its part, never as a figure', () => {
    const b = body();
    b.windows[1].medianSec = 5 as unknown as null;
    expect(checkLenderWait(b, 84532, A, B)).toEqual({ kind: 'malformed', part: 'windows[1].medianSec' });
    expect(checkLenderWait(body(), 1, A, B)).toEqual({ kind: 'malformed', part: 'chainId' });
    // A window the index's record does not wholly cover carries no counts.
    const c = body();
    Object.assign(c.windows[1], { state: 'history-incomplete', reason: null });
    expect(checkLenderWait(c, 84532, A, B)).toEqual({ kind: 'malformed', part: 'windows[1].counts' });
  });

  it('asks only for two distinct addresses', () => {
    expect(lenderWaitAskable(A, B)).toBe(true);
    expect(lenderWaitAskable(A, A)).toBe(false);
    expect(lenderWaitAskable('', B)).toBe(false);
  });

  it('splits a time into its two largest units, rounding down', () => {
    expect(splitWaitSeconds(59)).toEqual({ unit: 'under-minute' });
    expect(splitWaitSeconds(3599)).toEqual({ unit: 'minutes', m: 59 });
    expect(splitWaitSeconds(3 * 3600 + 25 * 60 + 59)).toEqual({ unit: 'hours', h: 3, m: 25 });
    expect(splitWaitSeconds(2 * 86400 + 5 * 3600)).toEqual({ unit: 'days', d: 2, h: 5 });
  });
});

describe('auto-lend share read (#4145 part 2a)', () => {
  const day = (d: number) => ({ day: d, blockNumber: d, blockAt: d * 86400, blockSettled: true, lentFromSlots: '1', available: '1' });
  const share = (n: number) => ({
    chainId: 84532,
    lendingAsset: A,
    notice: 'past-facts-not-a-forecast',
    scope: 'auto-lend-money-all-pairs',
    windowDays: 30,
    minDays: 20,
    state: n >= 20 ? 'shown' : 'withheld',
    reason: n >= 20 ? null : 'not-enough-activity',
    daysCounted: n,
    daysWithoutMoney: 0,
    shareBps: n >= 20 ? 5000 : null,
    days: Array.from({ length: n }, (_, i) => day(20_000 + i)),
  });

  it('passes a checked answer and refuses one whose share its days do not give', () => {
    expect(checkAutoLendShare(share(20), 84532, A).kind).toBe('answer');
    expect(checkAutoLendShare({ ...share(20), shareBps: 7000 }, 84532, A)).toEqual({ kind: 'malformed', part: 'shareBps' });
    expect(checkAutoLendShare(share(5), 84532, B)).toEqual({ kind: 'malformed', part: 'lendingAsset' });
  });
});
