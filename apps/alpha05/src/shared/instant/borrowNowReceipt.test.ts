import { describe, expect, it } from 'vitest';
import { walletDrawCeiling, type BorrowNowReview } from './borrowNow';
import { borrowNowKey } from './borrowNowReview';
import { borrowNowBlocker, borrowNowReceipt } from './borrowNowReceipt';

const A = '0x00000000000000000000000000000000000000aa' as const;
const copy = { text: (k: string) => k, format: (k: string) => k } as never;
const review = (over: Partial<BorrowNowReview>): BorrowNowReview =>
  ({
    terms: { lending: A, collateral: A, amount: 5n, maxRateBps: 500n, termDays: 30, collateralOffered: 10n, allowsPartialRepay: false },
    sources: [],
    searchComplete: true,
    state: { kind: 'no-source' },
    walletPart: 0n,
    allowance: 0n,
    approvalNeeded: false,
    approvalSteps: 0,
    identity: 'x',
    risk: null,
    lif: null,
    graceSeconds: null,
    opening: null,
    lateFee: null,
    stamp: { lineBps: 8_000, discountBps: 350 },
    lendingClass: 'liquid',
    collateralClass: 'liquid',
    readAt: 0,
    ...over,
  }) as BorrowNowReview;

describe('borrow now, a bounded source search (Codex round 8 on #3767)', () => {
  it('says no lender can take it only after every source was searched', () => {
    expect(borrowNowBlocker(review({ state: { kind: 'no-source' } }), null, copy)).toBe('borrowNow.stateNoSource');
    expect(borrowNowBlocker(review({ state: { kind: 'none-found' }, searchComplete: false }), null, copy)).toBe('borrowNow.stateNoneFound');
  });
  it('states on the receipt that the search was bounded, and only then', () => {
    expect(borrowNowReceipt(review({ searchComplete: false }), A, null, copy).consequences.map(String)).toContain('borrowNow.loseSearchBounded');
    expect(borrowNowReceipt(review({}), A, null, copy).consequences.map(String)).not.toContain('borrowNow.loseSearchBounded');
  });
});

describe('borrow now, the wallet-draw ceiling (Codex round 11 on #3767)', () => {
  it('a new allowance that moves the ceiling asks for a new confirmation', () => {
    const before = review({ walletPart: 4n, allowance: 6n });
    const after = review({ walletPart: 4n, allowance: 9n });
    expect(walletDrawCeiling(before)).toBe(6n);
    expect(walletDrawCeiling(after)).toBe(9n);
    expect(borrowNowKey(before)).not.toBe(borrowNowKey(after));
  });
  it('never states a ceiling above the collateral offered', () => {
    expect(walletDrawCeiling(review({ walletPart: 4n, allowance: 50n }))).toBe(10n);
    expect(walletDrawCeiling(review({ walletPart: 4n, allowance: 0n, approvalNeeded: true }))).toBe(4n);
  });
});

describe('borrow now, the opening stamp on collateral with no market price (Codex #4490 r5)', () => {
  it('signs no bound and says the line does not apply, and a changed class asks again', () => {
    const none = review({ collateralClass: 'illiquid', stamp: null });
    const rows = borrowNowReceipt(none, A, null, copy).rows.filter((r) => r.label.startsWith('openingStamp.'));
    expect(rows.map((r) => (r.value.kind === 'text' ? r.value.text : ''))).toEqual(['openingStamp.notLiquid']);
    expect(borrowNowKey(none)).not.toBe(borrowNowKey(review({})));
  });
  it('asks again when the lent asset’s class moves, which changes what the stamp does (Codex #4490 r6)', () => {
    expect(borrowNowKey(review({ lendingClass: 'distrusted' }))).not.toBe(borrowNowKey(review({})));
  });
});

describe('borrow now, each loan all in (#4444)', () => {
  const LIF = { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 50n, yearlyLimitBps: 300n };
  const plan = {
    fills: [
      { source: { kind: 0, offerId: 1n }, amount: 600_000_000n, rateBps: 400n, collateral: 1n },
      { source: { kind: 1, offerId: 2n }, amount: 400_000_000n, rateBps: 500n, collateral: 1n },
    ],
    total: 1_000_000_000n,
    collateralLocked: 2n,
  };
  const planned = (lif: typeof LIF | null) => review({ state: { kind: 'plan', plan } as never, lif });
  it('states one line per fill, each at its own rate', () => {
    const rows = borrowNowReceipt(planned(LIF), A, null, copy).rows.filter((r) => r.label === 'allIn.rowLoan');
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.value.kind === 'text' && r.sum !== undefined && r.note !== undefined)).toBe(true);
  });
  it('an unread fee rule: each line is "not known now"', () => {
    const rows = borrowNowReceipt(planned(null), A, null, copy).rows.filter((r) => r.label === 'allIn.rowLoan');
    expect(rows.map((r) => r.value)).toEqual([
      { kind: 'unknown', why: 'allIn.whyFee' },
      { kind: 'unknown', why: 'allIn.whyFee' },
    ]);
  });
  it('a fee rule changed between reading and signing asks for a new confirmation', () => {
    expect(borrowNowKey(planned(LIF))).not.toBe(borrowNowKey(planned({ ...LIF, firstPeriodBps: 30n })));
  });
});

it('binds the full amount and repayment deadline to review and shows no prompts without a match', () => {
  const initial = review({});
  const dated = review({ terms: { ...initial.terms, dueBy: 9999999n } });
  const strict = review({ terms: { ...dated.terms, fullOnly: true } });
  expect(borrowNowKey(initial)).not.toBe(borrowNowKey(dated));
  expect(borrowNowKey(dated)).not.toBe(borrowNowKey(strict));
  expect(borrowNowReceipt(strict, A, null, copy).prompts).toBe(0);
});

describe('borrow now, a term under a week (#4546)', () => {
  const short = (over: Partial<BorrowNowReview> = {}) => review({ terms: { ...review({}).terms, termDays: 3 }, ...over });
  it('adds what a short term changes, and only for a short term', () => {
    const titles = (r: BorrowNowReview) => (borrowNowReceipt(r, A, null, copy).sections ?? []).map((s) => s.title);
    expect(titles(short())).toContain('shortTerm.title');
    expect(titles(review({}))).not.toContain('shortTerm.title');
  });
  it('asks again when the grace period or the late fee it stated moves', () => {
    const fee = { firstDayBps: 100n, perDayBps: 50n, capBps: 500n };
    expect(borrowNowKey(short({ graceSeconds: 21_600n }))).not.toBe(borrowNowKey(short({ graceSeconds: 3_600n })));
    expect(borrowNowKey(short({ lateFee: fee }))).not.toBe(borrowNowKey(short({ lateFee: { ...fee, capBps: 600n } })));
  });
});
