import { describe, expect, it } from 'vitest';
import { OPEN } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { changedBetween, payerHolderBlocker, promptCount, reviewBlockers, type RepayReview, putBackPromptCount } from './repayReview';

const copy = { text: (k: string) => k } as never;
const A = '0x00000000000000000000000000000000000000aa' as const;

const review: RepayReview = {
  identity: '1:0xaa',
  loanId: 7n,
  loan: { status: 0, principal: 100n, principalAsset: A } as unknown as LoanDetails,
  lenderHolder: A,
  borrowerHolder: A,
  graceEnd: 5_000n,
  repayWindow: 'beforeGraceEnd',
  maturity: 4_000n,
  borrowerLock: 0,
  swapOrderDead: null,
  orderGivesWay: null,
  refinance: { offerId: 0n, live: false },
  payoff: { now: 101n, chainNow: 1_000n, chainReadAt: 0, atBy: 105n, by: 2_800n },
  capped: false,
  balance: 200n,
  allowance: 0n,
  approvalSteps: 1,
  source: 'wallet',
  vault: null,
  verdict: OPEN,
  readAt: 1,
};

describe('changedBetween', () => {
  it('never asks again for what moves by itself or costs the payer nothing', () => {
    // A pause moves both dates by a second each second, and lowers a late fee.
    const paused = { ...review, maturity: review.maturity! + 1n, graceEnd: review.graceEnd! + 1n, payoff: { ...review.payoff, atBy: review.payoff.atBy - 1n } };
    expect(changedBetween(review, paused, copy)).toBeNull();
    // A later kept moment at no higher cost.
    expect(changedBetween(review, { ...review, payoff: { ...review.payoff, by: review.payoff.by + 1n } }, copy)).toBeNull();
    // The lender side changing hands, however often.
    expect(changedBetween(review, { ...review, lenderHolder: null }, copy)).toBeNull();
    // The date coming sooner does count.
    expect(changedBetween(review, { ...review, graceEnd: review.graceEnd! - 1n }, copy)).toBe('repay.changedHolders');
  });

  it('does not count the payoff growing by the second as a change', () => {
    expect(changedBetween(review, { ...review, payoff: { ...review.payoff, now: 103n, chainNow: 1_012n } }, copy)).toBeNull();
  });
  it('reopens on a different figure at the kept moment, or a moved moment', () => {
    expect(changedBetween(review, { ...review, payoff: { ...review.payoff, atBy: review.payoff.atBy + 1n } }, copy)).toBe('repay.changedPayoff');
    expect(changedBetween(review, { ...review, payoff: { ...review.payoff, by: review.payoff.by - 1n } }, copy)).toBe('repay.changedPayoff');
  });
  it('reopens when any loan field the receipt states moved, a withdrawn collateral included', () => {
    expect(changedBetween(review, { ...review, loan: { ...review.loan, collateralAmount: 1n } }, copy)).toBe('repay.changedLoan');
    expect(changedBetween(review, { ...review, loan: { ...review.loan, collateralQuantity: 3n } }, copy)).toBe('repay.changedLoan');
    expect(changedBetween(review, { ...review, loan: { ...review.loan, useFullTermInterest: true } }, copy)).toBe('repay.changedLoan');
  });
  it('reopens when a holder, the approval steps or the verdict moved', () => {
    expect(changedBetween(review, { ...review, borrowerHolder: null }, copy)).toBe('repay.changedHolders');
    // A moved due date moves the grace clock the review shows.
    expect(changedBetween({ ...review, maturity: 4_001n }, { ...review, maturity: 4_000n }, copy)).toBe('repay.changedHolders');
    expect(changedBetween(review, { ...review, refinance: { offerId: 9n, live: true } }, copy)).toBe('repay.changedHolders');
    expect(changedBetween(review, { ...review, refinance: { offerId: 0n, live: true } }, copy)).toBe('repay.changedHolders');
    expect(changedBetween(review, { ...review, approvalSteps: 0 }, copy)).toBe('repay.changedFunds');
    expect(changedBetween(review, { ...review, allowance: review.allowance + 1n }, copy)).toBe('repay.changedFunds');
    expect(changedBetween(review, { ...review, verdict: { ...OPEN, state: 'unknown' } }, copy)).toBe('repay.changedVerdict');
  });
});

describe('reviewBlockers and promptCount', () => {
  it('blocks a wallet short of the payoff now, naming the shortfall', () => {
    const fmt = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}:${Object.values(v).join(',')}` } as never;
    const amt = (v: bigint) => `${v}`;
    expect(reviewBlockers({ ...review, balance: 90n }, A, fmt, amt)).toEqual(['repay.short:11']);
    expect(reviewBlockers(review, A, fmt, amt)).toEqual([]);
  });
  it('#4211: from the vault, blocks on the guard and the vault balance, never on the wallet', () => {
    const fmt = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}:${Object.values(v).join(',')}` } as never;
    const amt = (v: bigint) => `${v}`;
    const loan = { ...review.loan, assetType: 0, borrower: A } as LoanDetails;
    const vault = { ...review, loan, source: 'vault' as const, balance: 0n, vault: { blocker: { code: 0, opensAt: 0n }, spendable: 101n } };
    expect(reviewBlockers(vault, A, fmt, amt)).toEqual([]);
    expect(reviewBlockers({ ...vault, vault: { blocker: { code: 0, opensAt: 0n }, spendable: 100n } }, A, fmt, amt)).toEqual(['vaultPay.short:1']);
    expect(reviewBlockers({ ...vault, vault: { blocker: { code: 1, opensAt: 0n }, spendable: 500n } }, A, fmt, amt)).toEqual(['vaultPay.locked']);
    expect(reviewBlockers({ ...vault, vault: { blocker: { code: 2, opensAt: 0n }, spendable: 500n } }, A, fmt, amt)).toEqual(['vaultPay.newlyHeldNoTime']);
    expect(reviewBlockers({ ...vault, vault: null }, A, fmt, amt)).toEqual(['vaultPay.unread']);
    // A payment from the vault takes the repayment prompt alone, and puts nothing back.
    expect(promptCount(vault)).toBe(1);
    expect(putBackPromptCount(vault)).toBe(0);
  });
  it('#4211: reopens when the source, the guard or the vault cover moved', () => {
    const vault = { ...review, source: 'vault' as const, vault: { blocker: { code: 0, opensAt: 0n }, spendable: 200n } };
    expect(changedBetween(review, { ...review, source: 'vault' }, copy)).toBe('vaultPay.changed');
    expect(changedBetween(vault, { ...vault, vault: { blocker: { code: 1, opensAt: 0n }, spendable: 200n } }, copy)).toBe('vaultPay.changed');
    expect(changedBetween(vault, { ...vault, vault: { blocker: { code: 0, opensAt: 0n }, spendable: 100n } }, copy)).toBe('vaultPay.changed');
    // A wallet allowance moving does not reopen a payment from the vault.
    expect(changedBetween(vault, { ...vault, allowance: 9n, vault: { blocker: { code: 0, opensAt: 0n }, spendable: 150n } }, copy)).toBeNull();
  });
  it('counts the approval steps and the repayment', () => {
    expect(promptCount(review)).toBe(2);
    expect(promptCount({ ...review, approvalSteps: 0 })).toBe(1);
  });
  it('counts the put-back prompts that may follow apart: none without an approval, up to two through zero', () => {
    expect(putBackPromptCount({ ...review, approvalSteps: 0 })).toBe(0);
    expect(putBackPromptCount(review)).toBe(1);
    expect(putBackPromptCount({ ...review, approvalSteps: 2 })).toBe(2);
  });
});

describe('payerHolderBlocker (#3769)', () => {
  const C = '0x00000000000000000000000000000000000000cc' as const;
  const D = '0x00000000000000000000000000000000000000dd' as const;
  it('asks nothing of a reader the page named no holder to', () => {
    expect(payerHolderBlocker(review, C, undefined)).toBeNull();
  });
  it('asks nothing of the holder themself', () => {
    expect(payerHolderBlocker(review, A, null)).toBeNull();
  });
  it('waits for the payer to confirm', () => {
    expect(payerHolderBlocker(review, C, null)).toBe('unconfirmed');
  });
  it('stops when the holder read now is not the one named', () => {
    expect(payerHolderBlocker(review, C, D)).toBe('changed');
    expect(payerHolderBlocker({ ...review, borrowerHolder: null }, C, A)).toBe('changed');
  });
  it('passes when the named holder still holds it', () => {
    expect(payerHolderBlocker(review, C, A)).toBeNull();
  });
});
