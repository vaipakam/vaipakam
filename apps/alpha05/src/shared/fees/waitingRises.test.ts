import { describe, expect, it } from 'vitest';
import { NO_RISES, openingRiseLines, risesFrom, risesKey, shareRiseLines } from './waitingRises';

const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}:${v.rate ?? v.pct ?? v.fee}` } as never;
const AT = 2_000_000_000n;
const rows = [
  { fee: 0, waiting: [30n, 30n, 60n, 400n], effectiveAt: AT },
  { fee: 1, waiting: [1500n], effectiveAt: AT },
  { fee: 6, waiting: [], effectiveAt: 0n },
];

describe('announced fee rises', () => {
  it('reads each waiting figure by its fee, and none where nothing waits', () => {
    const w = risesFrom(rows);
    expect(w.openingFee).toEqual({ to: { firstPeriodBps: 30n, firstPeriodDays: 30n, yearlyBps: 60n, yearlyLimitBps: 400n }, from: AT });
    expect(w.interestShare).toEqual({ to: 1500n, from: AT });
    expect(w.notificationFee).toBeNull();
  });

  it('names a rise only where the standing terms can still open a loan after it', () => {
    const w = risesFrom(rows);
    expect(openingRiseLines(w, 30, 0n, copy)).toEqual(['feeRise.opening:0.3']);
    expect(openingRiseLines(w, 30, AT, copy)).toEqual([]);
    expect(shareRiseLines(w, AT + 1n, copy)).toEqual(['feeRise.share:15']);
    expect(shareRiseLines(NO_RISES, 0n, copy)).toEqual([]);
  });

  it('says so when the rises could not be read', () => {
    expect(openingRiseLines(null, 30, 0n, copy)).toEqual(['feeRise.unread']);
    expect(shareRiseLines(null, 0n, copy)).toEqual(['feeRise.unread']);
  });

  it('keys a moved date or figure differently', () => {
    const w = risesFrom(rows);
    expect(risesKey(w)).not.toBe(risesKey({ ...w, interestShare: { to: 1500n, from: AT + 1n } }));
    expect(risesKey(null)).not.toBe(risesKey(NO_RISES));
  });
});
