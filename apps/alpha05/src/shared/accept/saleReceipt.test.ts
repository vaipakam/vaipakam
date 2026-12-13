import { describe, expect, it } from 'vitest';
import { saleEarlyLine, saleGraceSeconds } from './saleReceipt';

const copy = { format: (k: string, v: Record<string, string>) => `${k}:${JSON.stringify(v)}` } as never;
const amt = (a: bigint) => a.toString();

describe('saleGraceSeconds', () => {
  it('is the running loan’s own grace from its clock, not the listing’s remaining days', () => {
    // A 90-day loan carries a week of grace whatever is left of it.
    expect(saleGraceSeconds({ dueAt: 1_000_000, graceEnd: 1_000_000 + 7 * 86_400 })).toBe(BigInt(7 * 86_400));
  });
  it('never goes below zero', () => {
    expect(saleGraceSeconds({ dueAt: 10, graceEnd: 5 })).toBe(0n);
  });
});

describe('saleEarlyLine', () => {
  it('measures a pro-rata early repayment from now, halfway to the due date', () => {
    const now = 1_000_000;
    const line = saleEarlyLine({ dueAt: now + 20 * 86_400 }, false, 200n, now, amt, copy) as string;
    expect(line.startsWith('saleTake.earlyProRata:')).toBe(true);
    expect(line).toContain('"half":"100"');
    expect(line).toContain('"full":"200"');
    expect(line).toContain('"date"');
  });
  it('says the whole term stays owed on a full-term loan', () => {
    const line = saleEarlyLine({ dueAt: 2 }, true, 300n, 1, amt, copy) as string;
    expect(line).toBe('saleTake.earlyFull:{"full":"300"}');
  });
});
