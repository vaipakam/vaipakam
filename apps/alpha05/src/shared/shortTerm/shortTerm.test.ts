import { describe, expect, it } from 'vitest';
import { copyEntry, oneDay, type CopyKey } from '../copy/useCopy';
import { readText } from '../receipt/types';
import { isShortTerm, shortTermSections, type ShortTermFacts } from './shortTerm';

const fill = (key: CopyKey, vars: Readonly<Record<string, string>> = {}) => Object.entries(vars).reduce((t, [k, v]) => t.replaceAll(`{{${k}}}`, v), copyEntry(key).text);
const copy = { text: (k: CopyKey) => fill(k), format: fill } as never;
const amount = (v: bigint, exact: boolean) => (exact ? `${v}!` : `${v}`);
const facts = (over: Partial<ShortTermFacts> = {}): ShortTermFacts => ({
  termDays: 3,
  graceSeconds: 21_600n,
  lateFee: { firstDayBps: 100n, perDayBps: 50n, capBps: 500n },
  principal: 10_000n,
  proRata: true,
  ...over,
});
const lines = (f: ShortTermFacts, exact = false) => shortTermSections(f, amount, copy).flatMap((s) => s.body.map((b) => readText(b, exact)));

describe('what a short term changes', () => {
  it('is stated below seven days and not from seven on', () => {
    expect([1, 6, 7, 30].map(isShortTerm)).toEqual([true, true, false, false]);
    expect(shortTermSections(facts({ termDays: 7n }), amount, copy)).toEqual([]);
  });
  it('states the grace period and the late fee in the lent asset, exactly when asked', () => {
    const [grace, late, longer] = lines(facts());
    expect(grace).toContain('6 h');
    expect(late).toContain('On 10000 it is 100 (1%)');
    expect(late).toContain('0.5% more each further day, at most 500 (5%)');
    expect(longer).toContain('can be repaid on the same day');
    expect(longer).toContain('initiation fee is set by the full term');
    expect(lines(facts(), true)[1]).toContain('On 10000! it is 100! (1%)');
  });
  it('says a figure is unread rather than leaving it out', () => {
    const [grace, late] = lines(facts({ graceSeconds: null, lateFee: null }));
    expect(grace).toContain('could not be read');
    expect(late).toContain('could not be read');
  });
  it('tells a borrower on the whole term’s interest what interest by time does', () => {
    expect(lines(facts({ proRata: false }))[2]).toContain('You chose the whole term’s interest.');
  });
});

describe('a one-day term in words', () => {
  it('reads "1 day", and leaves every other number alone', () => {
    expect(oneDay('1 days for each loan')).toBe('1 day for each loan');
    expect(oneDay('11 days, 0.1 days, 1,1 days, 21 days')).toBe('11 days, 0.1 days, 1,1 days, 21 days');
  });
});
