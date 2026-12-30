import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { LoanFacetABI } from '@vaipakam/contracts/abis';
import { describe, expect, it } from 'vitest';
import { resolveTermAt, type SingleOffer } from '../offers/acceptTerms';
import type { IntentSummary } from '../offers/intents';
import type { IntentVerdict } from '../autolend/whyIntent';
import { lifFeeOf } from '../offers/initiationFee';
import { filledLoan, measureSlotFill, spentCredit, slotFillBlockers, slotFillChanged, slotFillTermsChanged, slotFillReceipt, type SlotFillReview } from './slotFill';

const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => (v ? `${k}:${Object.values(v).join('|')}` : k) } as never;
const words = { amount: (_a: `0x${string}`, v: bigint) => v.toString(), symbol: () => 'TOK' };

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const LEND = '0x00000000000000000000000000000000000000a1' as const;
const COLL = '0x00000000000000000000000000000000000000c1' as const;
const BORROWER = '0x00000000000000000000000000000000000000b1' as const;

const offer = (p: Partial<SingleOffer> = {}): SingleOffer =>
  ({ id: 9n, collateralKind: 'single', offerType: 1, creator: BORROWER, lendingAsset: LEND, collateralAsset: COLL, amount: 1000n, durationDays: 365n, refinanceTargetLoanId: 0n, useFullTermInterest: false, allowsPartialRepay: false, periodicInterestCadence: 0, allowsPrepayListing: false, allowsParallelSale: false, collateralAssetType: 0, parallelSaleOrderHash: `0x${'0'.repeat(64)}`, ...p }) as unknown as SingleOffer;
const ok = (p: Partial<IntentVerdict> = {}): IntentVerdict => ({ intentError: 0, matchError: 0, riskBlock: 0, matchRateBps: 500n, matchAmount: 1000n, reqCollateral: 0n, spendsPriorityCredit: false, refusal: '0x', ...p });
const review = (p: Partial<SlotFillReview> = {}): SlotFillReview => ({
  identity: 'x',
  offerId: 9n,
  offer: offer(),
  slot: {} as IntentSummary,
  collateral: COLL,
  slotNo: 0,
  fill: 1000n,
  verdict: ok(),
  treasuryFeeBps: 1000n,
  lif: null,
  classes: null,
  refinanceCover: null,
  offerListing: 'none',
  block: 5n,
  readAt: 0,
  ...p,
});

describe('slotFillBlockers', () => {
  it('names a slot no longer running, then the preview refusal, and nothing when it passes', () => {
    expect(slotFillBlockers(review({ slot: null }), copy)).toEqual(['lendNow.slotGone']);
    expect(slotFillBlockers(review({ verdict: null }), copy)).toEqual(['lendNow.slotUnanswered']);
    expect(slotFillBlockers(review({ verdict: ok({ intentError: 11 }) }), copy)).toHaveLength(1);
    expect(slotFillBlockers(review(), copy)).toEqual([]);
  });
});

describe('slotFillChanged', () => {
  it('reports the amount, then the rate, then the answer', () => {
    expect(slotFillChanged(review(), review({ fill: 900n }), copy)).toBe('lendNow.changedAmount');
    expect(slotFillChanged(review(), review({ verdict: ok({ matchRateBps: 600n }) }), copy)).toBe('lendNow.changedRate');
    expect(slotFillChanged(review(), review({ verdict: ok({ riskBlock: 2 }) }), copy)).toBe('lendNow.changedVerdict');
    expect(slotFillChanged(review(), review({ lif: { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 80n, yearlyLimitBps: 300n } }), copy)).toBe('lendNow.changedFee');
    expect(slotFillChanged(review(), review({ block: 6n }), copy)).toBeNull();
  });
  it('reports a move to or from spending a priority credit (Codex #4505 r9)', () => {
    expect(slotFillChanged(review(), review({ verdict: ok({ spendsPriorityCredit: true, refusal: '0x' }) }), copy)).toBe('lendNow.changedCredit');
  });
  it('reports the collateral the fill locks moving, to or from none named (Codex #4505 r5)', () => {
    const at = (c: bigint) => review({ verdict: ok({ reqCollateral: c }) });
    expect(slotFillChanged(at(500n), at(600n), copy)).toBe('lendNow.changedCollateral');
    expect(slotFillChanged(at(0n), at(600n), copy)).toBe('lendNow.changedCollateral');
    expect(slotFillChanged(at(500n), at(0n), copy)).toBe('lendNow.changedCollateral');
    expect(slotFillChanged(at(500n), at(500n), copy)).toBeNull();
    // An open review restates it, price update after price update.
    expect(slotFillTermsChanged(at(500n), at(600n), copy)).toBeNull();
    expect(slotFillTermsChanged(review(), review({ fill: 900n }), copy)).toBe('lendNow.changedAmount');
  });
  it("reports the protocol's share moving, to or from unread, and the request's terms changing", () => {
    expect(slotFillChanged(review(), review({ treasuryFeeBps: 1200n }), copy)).toBe('lendNow.changedFee');
    expect(slotFillChanged(review(), review({ treasuryFeeBps: null }), copy)).toBe('lendNow.changedFee');
    expect(slotFillChanged(review({ treasuryFeeBps: null }), review(), copy)).toBe('lendNow.changedFee');
    expect(slotFillChanged(review(), review({ offer: offer({ useFullTermInterest: true }) }), copy)).toBe('lendNow.changedTerms');
    expect(slotFillChanged(review(), review({ offer: offer({ periodicInterestCadence: 1 }) }), copy)).toBe('lendNow.changedTerms');
    expect(slotFillChanged(review({ offerListing: 'live' }), review({ offerListing: 'ended' }), copy)).toBe('lendNow.changedTerms');
  });
  it("compares a due-by request's term as each review captured it at its block time, never at the device clock (Codex #4884 r6)", () => {
    const T = 1_800_000_000n;
    const dated = offer({ durationDays: 30n, dueBy: T + 7n * 86_400n + 10n } as Partial<SingleOffer>);
    const at = (t: bigint) => review({ offer: resolveTermAt(dated, t) });
    // Read on either side of the date's next whole day: the terms differ.
    expect(slotFillChanged(at(T), at(T + 20n), copy)).toBe('lendNow.changedTerms');
    // Read within the same whole day: nothing moved, whatever the device clock says now.
    expect(slotFillChanged(at(T), at(T + 5n), copy)).toBeNull();
    // The receipt states the captured term.
    const rows = slotFillReceipt(at(T), words, copy).rows;
    expect(rows.find((r) => r.label === 'lendNow.rowTerm')?.value).toEqual({ kind: 'text', text: 'lendNow.termDays:7' });
  });
});

describe('slotFillReceipt', () => {
  it('states the fill, the rate, the interest with its fee, and leaves the collateral to the fill', () => {
    const r = slotFillReceipt(review(), words, copy);
    const labels = r.rows.map((x) => x.label);
    expect(labels.slice(0, 7)).toEqual(['lendNow.rowRequest', 'lendNow.rowFrom', 'lendNow.rowLent', 'lendNow.rowOpeningFee', 'lendNow.rowBorrowerGets', 'lendNow.rowRate', 'lendNow.rowTerm']);
    // The opening fee terms were not read: both figures are unknown, never zero.
    expect(r.rows[3].value.kind).toBe('unknown');
    expect(r.rows[4].value.kind).toBe('unknown');
    // The request's lifecycle terms, as a wallet-funded accept states them.
    expect(labels).toEqual(expect.arrayContaining(['accept.rowInterest', 'accept.rowSchedule', 'accept.rowPartial']));
    expect(labels.slice(-2)).toEqual(['lendNow.rowCollateral', 'lendNow.rowInterest']);
    expect(r.rows[2].value).toEqual({ kind: 'amount', asset: LEND, amount: 1000n });
    expect(r.rows.at(-2)!.value.kind).toBe('unknown');
    // 1000 at 5% for a year is 50.
    expect(r.rows.at(-1)!.value).toEqual({ kind: 'amount', asset: LEND, amount: 50n });
    expect(r.consequences).toEqual(['lendAccept.loseProRata', 'lendNow.fromBalanceNote']);
    expect(r.prompts).toBe(1);
  });
  it('states an unread rate as unknown and names no interest figure', () => {
    const r = slotFillReceipt(review({ verdict: null }), words, copy);
    expect(r.rows.find((x) => x.label === 'lendNow.rowRate')!.value.kind).toBe('unknown');
    expect(r.rows.some((x) => x.label === 'lendNow.rowInterest')).toBe(false);
  });
  it('states full-term interest and a schedule as the request sets them', () => {
    const r = slotFillReceipt(review({ offer: offer({ useFullTermInterest: true, periodicInterestCadence: 1 }) }), words, copy);
    expect(r.consequences[0]).toBe('lendAccept.loseFullTerm');
    expect(r.consequences.some((c) => String(c).startsWith('lendAccept.loseCadence'))).toBe(true);
  });
  it('states the opening fee, what the borrower receives, and the collateral the setting locks', () => {
    const lif = { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 80n, yearlyLimitBps: 300n };
    const r = slotFillReceipt(review({ fill: 1_000_000n, lif, verdict: ok({ matchAmount: 1_000_000n, reqCollateral: 1_500n }) }), words, copy);
    const fee = lifFeeOf(1_000_000n, lif, 365n);
    expect(fee).toBeGreaterThan(0n);
    const byLabel = (l: string) => r.rows.find((x) => x.label === l)!;
    expect(byLabel('lendNow.rowOpeningFee').value).toEqual({ kind: 'amount', asset: LEND, amount: fee });
    expect(byLabel('lendNow.rowBorrowerGets').value).toEqual({ kind: 'amount', asset: LEND, amount: 1_000_000n - fee });
    expect(byLabel('lendNow.rowCollateral').value).toEqual({ kind: 'amount', asset: COLL, amount: 1_500n });
    expect(byLabel('lendNow.rowCollateral').binding).toBe(false);
  });
  it('names the loan a refinance pays off in place of what the borrower receives', () => {
    const r = slotFillReceipt(review({ offer: offer({ refinanceTargetLoanId: 4n }), lif: { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 80n, yearlyLimitBps: 300n } }), words, copy);
    expect(r.rows.some((x) => x.label === 'lendNow.rowPaysOff:4')).toBe(true);
    expect(r.rows.some((x) => x.label === 'lendNow.rowBorrowerGets')).toBe(false);
  });
  it('states a fill that spends a priority credit (Codex #4505 r9)', () => {
    const rows = slotFillReceipt(review({ verdict: ok({ spendsPriorityCredit: true, refusal: '0x' }) }), words, copy).rows;
    expect(rows.find((r) => r.label === 'lendNow.rowCredit')?.value).toEqual({ kind: 'text', text: 'lendNow.spendsCredit' });
    expect(slotFillReceipt(review(), words, copy).rows.some((r) => r.label === 'lendNow.rowCredit')).toBe(false);
  });
  it('says when the request repays a loan', () => {
    const r = slotFillReceipt(review({ offer: offer({ refinanceTargetLoanId: 4n }) }), words, copy);
    expect(r.consequences[0]).toBe('lendNow.refinance:4');
  });
});

const loanLog = (borrower: `0x${string}`, loanId: bigint, principal: bigint, address: `0x${string}` = DIAMOND): Log =>
  ({
    address,
    topics: encodeEventTopics({ abi: LoanFacetABI as Abi, eventName: 'LoanInitiated', args: { loanId, offerId: 9n, lender: LEND } } as never),
    data: encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }],
      [borrower, principal, 10n, LEND, borrower],
    ),
    blockNumber: 1n,
    transactionHash: '0x01',
    logIndex: 0,
    blockHash: '0x02',
    transactionIndex: 0,
    removed: false,
  }) as unknown as Log;

describe('filledLoan', () => {
  it("reads the loan opened for the request's borrower from the Diamond's own logs", () => {
    expect(filledLoan([loanLog(BORROWER, 3n, 1000n)], DIAMOND, BORROWER)).toEqual({ loanId: 3n, principal: 1000n });
    expect(filledLoan([loanLog(BORROWER, 3n, 1000n, LEND)], DIAMOND, BORROWER)).toBeNull();
    expect(filledLoan([loanLog(LEND, 3n, 1000n)], DIAMOND, BORROWER)).toBeNull();
  });
  it('measures the fill as a loan opened, or as not done', () => {
    expect(measureSlotFill(review(), [loanLog(BORROWER, 3n, 1000n)], DIAMOND, words, copy)).toEqual([{ status: 'done', label: 'lendNow.legLoan:3|1000' }]);
    expect(measureSlotFill(review(), [], DIAMOND, words, copy)[0].status).toBe('unknown');
  });
});

const creditLog = (loanId: bigint, creditsLeft: bigint): Log =>
  ({
    address: DIAMOND,
    topics: encodeEventTopics({ abi: LoanFacetABI as Abi, eventName: 'IntentPriorityFill', args: { owner: LEND, lendingAsset: LEND, collateralAsset: COLL } } as never),
    data: encodeAbiParameters([{ type: 'uint8' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint256' }], [0, loanId, LEND, creditsLeft]),
    blockNumber: 1n,
    transactionHash: '0x01',
    logIndex: 1,
    blockHash: '0x02',
    transactionIndex: 0,
    removed: false,
  }) as unknown as Log;

describe('spentCredit (Codex #4505 r9)', () => {
  it('reads the credit a fill spent from its own logs and reports it with the loan', () => {
    expect(spentCredit([creditLog(3n, 4n)], DIAMOND, 3n)).toEqual({ left: 4n });
    expect(spentCredit([creditLog(5n, 4n)], DIAMOND, 3n)).toBeNull();
    expect(measureSlotFill(review(), [loanLog(BORROWER, 3n, 1000n), creditLog(3n, 4n)], DIAMOND, words, copy)).toEqual([
      { status: 'done', label: 'lendNow.legLoan:3|1000' },
      { status: 'done', label: 'lendNow.legCredit:3|4' },
    ]);
  });
});
