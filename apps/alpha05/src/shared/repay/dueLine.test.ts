import { describe, expect, it } from 'vitest';
import { dueSection, type DueFacts } from './dueLine';
import { readText } from '../receipt/types';
import { formatLocal } from '../ui/format';

const copy = { text: (k: string) => k, format: (k: string, v: Record<string, unknown>) => `${k} ${Object.values(v).join('|')}` } as never;
const facts = (over: Partial<DueFacts> = {}): DueFacts => ({ total: 105n, termDays: 90n, graceSeconds: 86_400n, cadence: 0, opensAt: 1_800_000_000, ...over });
const lines = (f: DueFacts) => dueSection(f, (v) => String(v), copy).body.map((l) => readText(l, false));

describe('what the borrower repays, and by when (#4531)', () => {
  it('states the whole amount, the due date and the last day before a default', () => {
    const due = 1_800_000_000 + 90 * 86_400;
    expect(lines(facts())).toEqual([`dueLine.now 105|${formatLocal(due)}`, `dueLine.grace ${formatLocal(due + 86_400)}`]);
  });
  it('names the first interest payment where the loan has a schedule', () => {
    expect(lines(facts({ cadence: 1 }))[2]).toBe(`dueLine.first ${formatLocal(1_800_000_000 + 30 * 86_400)}`);
  });
  it('counts days, not dates, where the opening waits for a lender', () => {
    expect(lines(facts({ opensAt: null, cadence: 1 }))).toEqual(['dueLine.later 105|90', 'dueLine.firstLater 30']);
  });
  it('an unread grace period is said to be unread', () => {
    expect(lines(facts({ graceSeconds: null }))[1]).toBe('shortTerm.graceUnread');
  });
  it('writes the date in the reader’s own time zone, and names the zone', () => {
    expect(formatLocal(1_800_000_000, 'en-GB', 'UTC')).toMatch(/15 Jan(uary)? 2027.*08:00.*UTC/);
    expect(formatLocal(1_800_000_000, 'en-GB', 'Asia/Kolkata')).toMatch(/13:30/);
  });
});
