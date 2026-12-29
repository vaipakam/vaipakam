import { describe, expect, it } from 'vitest';
import { allInCost, hundredthsText, sameAllIn, tenthsText, termHundredthsUp } from './allInCost';
import { allInRow, viewerWouldBorrow } from './allInRow';
import { lifFeeOf, type LifTerms } from './initiationFee';
import { interestAtDue } from './model';

/** The fee rule the review fixtures read: 0.2% over the first 30 days, then 0.5% a year. */
const LIF: LifTerms = { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 50n, yearlyLimitBps: 300n };
/** 1,000 of a 6-decimal asset, at 10% a year. */
const AMOUNT = 1_000_000_000n;
const RATE = 1000n;

function cost(days: bigint, discounted: boolean) {
  const listFee = lifFeeOf(AMOUNT, LIF, days);
  return allInCost({ amount: AMOUNT, interest: interestAtDue(AMOUNT, RATE, days), fee: discounted ? listFee / 2n : listFee, termDays: days });
}

describe('allInCost (#4444)', () => {
  it.each([
    // [term, discounted, interest, fee, tenths]
    [1n, false, 273_972n, 66_666n, 125n],
    [1n, true, 273_972n, 33_333n, 113n],
    [30n, false, 8_219_178n, 2_000_000n, 125n],
    [30n, true, 8_219_178n, 1_000_000n, 113n],
    [365n, false, 100_000_000n, 6_589_041n, 108n],
    [365n, true, 100_000_000n, 3_294_520n, 104n],
  ])('a %s-day loan (discounted: %s): interest and fee over what is received, to a year', (days, discounted, interest, fee, tenths) => {
    const c = cost(days, discounted);
    expect(c).toMatchObject({ kind: 'known', interest, fee, received: AMOUNT - fee, total: interest + fee, tenths });
  });

  it('a short loan: the fee weighs more than the interest, and the figure shows it', () => {
    const c = cost(1n, false);
    if (c.kind !== 'known') throw new Error('unknown');
    // 10% interest a year, but 12.5% all in.
    expect(c.tenths).toBeGreaterThan(RATE / 10n);
  });

  it('rounds up, never down, at the boundary', () => {
    // Exactly 10.0% a year: no rounding.
    expect(allInCost({ amount: 1000n, interest: 100n, fee: 0n, termDays: 365n })).toMatchObject({ tenths: 100n });
    expect(allInCost({ amount: 1000n, interest: 101n, fee: 0n, termDays: 365n })).toMatchObject({ tenths: 101n });
    // 10.01% a year reads 10.1, never 10.0.
    expect(allInCost({ amount: 1000n, interest: 99n, fee: 1n, termDays: 365n })).toMatchObject({ tenths: 101n });
  });

  it('the base is the amount received, not the amount borrowed', () => {
    // 10 on 1,000 borrowed with a fee of 500: 510 on 500 received is 102%.
    expect(allInCost({ amount: 1000n, interest: 10n, fee: 500n, termDays: 365n })).toMatchObject({ received: 500n, tenths: 1020n });
  });

  it('gives no figure for an unread fee, a fee that takes everything, or no term', () => {
    expect(allInCost({ amount: AMOUNT, interest: 1n, fee: null, termDays: 30n })).toEqual({ kind: 'unknown', why: 'fee' });
    expect(allInCost({ amount: 1000n, interest: 1n, fee: 1000n, termDays: 30n })).toEqual({ kind: 'unknown', why: 'nothing-received' });
    expect(allInCost({ amount: 1000n, interest: 1n, fee: 1n, termDays: 0n })).toEqual({ kind: 'unknown', why: 'term' });
  });

  it('a fee rule changed between reading and signing changes the figure', () => {
    const before = cost(30n, false);
    const after = allInCost({ amount: AMOUNT, interest: interestAtDue(AMOUNT, RATE, 30n), fee: lifFeeOf(AMOUNT, { ...LIF, firstPeriodBps: 40n }, 30n), termDays: 30n });
    expect(sameAllIn(before, after)).toBe(false);
    expect(sameAllIn(before, cost(30n, false))).toBe(true);
  });

  it('writes tenths and hundredths of a percent', () => {
    expect(tenthsText(125n)).toBe('12.5');
    expect(tenthsText(120n)).toBe('12');
    expect(tenthsText(7n)).toBe('0.7');
    expect(hundredthsText(1234n)).toBe('12.34');
    expect(hundredthsText(1230n)).toBe('12.3');
    expect(hundredthsText(1200n)).toBe('12');
    expect(hundredthsText(5n)).toBe('0.05');
    const c = cost(30n, false);
    if (c.kind !== 'known') throw new Error('unknown');
    // 10,219,178 on 998,000,000 over the term: 1.024%, rounded up to 1.03.
    expect(hundredthsText(termHundredthsUp(c))).toBe('1.03');
  });
});

/** A copy stand-in that returns the key, so a test reads which line was chosen. */
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` };
const amount = (v: bigint) => v.toString();

describe('allInRow (#4444)', () => {
  const base = { amount: AMOUNT, interest: interestAtDue(AMOUNT, RATE, 30n), fee: 2_000_000n, termDays: 30n, rateBps: RATE, proRata: true, partialRepay: false } as const;

  it('states the figure with the parts it is made of, and the sum one tap away', () => {
    const row = allInRow({ ...base, feeBasis: 'own' }, amount, copy);
    expect(row.label).toBe('allIn.row');
    expect(row.binding).toBe(false);
    expect(row.value).toMatchObject({ kind: 'text' });
    const line = row.value.kind === 'text' ? row.value.text : '';
    expect(line).toContain('allIn.line{');
    expect(line).toContain('"pct":"12.5"');
    expect(line).toContain('"rate":"10"');
    expect(line).toContain('"fee":"2000000"');
    expect(line).toContain('"received":"998000000"');
    expect(line).toContain('"days":"30"');
    expect(row.sum?.label).toBe('allIn.sumTitle');
    expect(row.sum?.body).toHaveLength(5);
  });

  it('says what it leaves out, and how an early repayment changes it', () => {
    expect(allInRow({ ...base, feeBasis: 'own' }, amount, copy).note).toBe('allIn.leaves allIn.early');
    expect(allInRow({ ...base, feeBasis: 'own', proRata: false }, amount, copy).note).toBe('allIn.leaves allIn.earlyFullTerm');
    // Under the full term's interest, a partial repayment still lowers the future interest on what it repays.
    expect(allInRow({ ...base, feeBasis: 'own', proRata: false, partialRepay: true }, amount, copy).note).toBe('allIn.leaves allIn.earlyFullTermPartial');
  });

  it('at the list fee, says a discount can only lower it', () => {
    const row = allInRow({ ...base, feeBasis: 'list' }, amount, copy);
    expect(row.value.kind === 'text' && row.value.text.startsWith('allIn.lineList{')).toBe(true);
    expect(String(row.sum?.body[1])).toContain('allIn.sumFeeList');
  });

  it('an unread fee: "not known now", never a figure', () => {
    const row = allInRow({ ...base, fee: null, feeBasis: 'list' }, amount, copy);
    expect(row.value).toEqual({ kind: 'unknown', why: 'allIn.whyFee' });
    expect(row.sum).toBeUndefined();
  });
});

describe('viewerWouldBorrow (#4444)', () => {
  const base = { viewer: true, mine: false, lend: true, erc20: true, open: true, purpose: 'plain' };
  it("shows on a lender's offer to another wallet, and on the wallet's own plain request", () => {
    expect(viewerWouldBorrow(base)).toBe(true);
    expect(viewerWouldBorrow({ ...base, lend: false, mine: true })).toBe(true);
  });
  it("is absent on a lender's view, a listing, a rental, a closed offer, or with no wallet", () => {
    expect(viewerWouldBorrow({ ...base, mine: true })).toBe(false);
    expect(viewerWouldBorrow({ ...base, lend: false })).toBe(false);
    expect(viewerWouldBorrow({ ...base, purpose: 'loan-sale' })).toBe(false);
    expect(viewerWouldBorrow({ ...base, purpose: 'offset' })).toBe(false);
    // A refinance's new principal pays the old lender: nothing is received.
    expect(viewerWouldBorrow({ ...base, lend: false, mine: true, purpose: 'refinance' })).toBe(false);
    expect(viewerWouldBorrow({ ...base, erc20: false })).toBe(false);
    expect(viewerWouldBorrow({ ...base, open: false })).toBe(false);
    expect(viewerWouldBorrow({ ...base, viewer: false })).toBe(false);
  });
});
