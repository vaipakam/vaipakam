import { describe, expect, it } from 'vitest';
import { OPEN } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { addReceipt, heldText } from './addReceipt';
import { addBlockers, addChanged, addPromptCount, addVaultAvailability, type AddReview } from './addReview';

const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => (v?.amount ? `${k}#${v.amount}` : k) } as never;
const A = '0x00000000000000000000000000000000000000aa' as const;

const review: AddReview = {
  identity: '1:0xaa',
  loanId: 7n,
  amount: 50n,
  loan: { status: 0, assetType: 0, collateralAsset: A, collateralAmount: 100n, principal: 10n, principalAsset: A, borrowerTokenId: 2n, borrower: A } as unknown as LoanDetails,
  borrowerHolder: A,
  borrowerLock: 0,
  swapOrderDead: null,
  orderByAnyone: null,
  healthFactor: 2n * 10n ** 18n,
  ltvBps: 4000n,
  paused: false,
  balance: 80n,
  allowance: 0n,
  approvalSteps: 1,
  source: 'wallet',
  vault: null,
  amountCheck: { ok: true },
  verdict: OPEN,
  readAt: 1,
};
const lines = (r: AddReview) => addReceipt(r, null, copy).consequences.map(String);

describe('addReceipt', () => {
  it('states the cure only for a loan in fallback', () => {
    expect(lines(review)).not.toContain('addColl.fallbackCure');
    expect(lines({ ...review, loan: { ...review.loan, status: 4 } })).toContain('addColl.fallbackCure');
  });
  it('states the pause posture in every case', () => {
    expect(lines(review)).toContain('addColl.pauseOpen');
    expect(lines({ ...review, paused: true })).toContain('addColl.pausedOpen');
    expect(lines({ ...review, paused: null })).toContain('addColl.pauseUnread');
  });
  it('promises a put-back only when it approves', () => {
    expect(lines(review)).toContain('addColl.approvalBack');
    expect(lines({ ...review, approvalSteps: 0 })).not.toContain('addColl.approvalBack');
  });
  it('states an unread health factor as unknown', () => {
    const hf = addReceipt({ ...review, healthFactor: null }, null, copy).rows.find((r) => r.label === 'addColl.rowHfNow')?.value;
    expect(hf?.kind).toBe('unknown');
    expect(lines({ ...review, healthFactor: null })).toContain('addColl.figuresUnread');
    expect(lines({ ...review, ltvBps: null })).toContain('addColl.figuresUnread');
    expect(lines(review)).not.toContain('addColl.figuresUnread');
  });
  it('says when it takes down an order anyone posted, never for the holder’s own', () => {
    expect(lines({ ...review, borrowerLock: 4, orderByAnyone: true })).toContain('addColl.orderTakenDown');
    expect(lines({ ...review, borrowerLock: 4, orderByAnyone: false })).not.toContain('addColl.orderTakenDown');
    expect(lines(review)).not.toContain('addColl.orderTakenDown');
  });
});

describe('addChanged and addBlockers', () => {
  it('reopens on a stated loan field, a holder, the allowance or the verdict, not on the health factor', () => {
    expect(addChanged(review, { ...review, loan: { ...review.loan, collateralAmount: 90n } }, copy)).toBe('repay.changedLoan');
    expect(addChanged(review, { ...review, borrowerLock: 4 }, copy)).toBe('repay.changedHolders');
    expect(addChanged(review, { ...review, swapOrderDead: true }, copy)).toBe('repay.changedHolders');
    expect(addChanged(review, { ...review, allowance: 1n }, copy)).toBe('repay.changedFunds');
    expect(addChanged(review, { ...review, verdict: { ...OPEN, state: 'unknown' } }, copy)).toBe('repay.changedVerdict');
    expect(addChanged(review, { ...review, healthFactor: 3n * 10n ** 18n, ltvBps: 3000n }, copy)).toBeNull();
  });
  it('blocks a wallet short of the amount, naming the shortfall', () => {
    const amt = (v: bigint) => String(v);
    expect(addBlockers({ ...review, amountCheck: { ok: false, why: 'over-balance' }, balance: 30n }, A, copy, amt)).toEqual(['addColl.short#20']);
    expect(addBlockers(review, A, copy, amt)).toEqual([]);
  });
  it('counts the approval steps and the top-up', () => {
    expect(addPromptCount(review)).toBe(2);
    expect(addPromptCount({ ...review, approvalSteps: 0 })).toBe(1);
  });
});

describe('addReceipt custody and loss', () => {
  const B = '0x00000000000000000000000000000000000000bb' as const;
  it('always states that added collateral can be lost', () => {
    expect(lines(review)).toContain('addColl.canLose');
  });
  it('names the recorded borrower’s vault for a transferred position in fallback', () => {
    expect(heldText(review, copy)).toBe('addColl.held');
    expect(heldText({ ...review, borrowerHolder: B }, copy)).toBe('addColl.held');
    expect(heldText({ ...review, borrowerHolder: B, loan: { ...review.loan, status: 4 } }, copy)).toBe('addColl.heldRecorded');
    expect(heldText({ ...review, borrowerHolder: null, loan: { ...review.loan, status: 4 } }, copy)).toBe('addColl.heldRecordedUnread');
  });
});

describe('#4211 top-up from the vault', () => {
  const amt = (v: bigint) => String(v);
  const vaultReview = (over: Partial<AddReview> = {}): AddReview => ({
    ...review,
    source: 'vault',
    amountCheck: { ok: false, why: 'over-balance' },
    balance: 0n,
    vault: { blocker: { code: 0, opensAt: 0n }, spendable: 60n },
    ...over,
  });
  it('is open from the vault when it holds the amount, whatever the wallet holds', () => {
    expect(addBlockers(vaultReview(), A, copy, amt)).toEqual([]);
    expect(addVaultAvailability(vaultReview(), A)).toEqual({ kind: 'open' });
  });
  it('ignores the newly-held wait on a top-up', () => {
    expect(addVaultAvailability(vaultReview({ vault: { blocker: { code: 2, opensAt: 99n }, spendable: 60n } }), A).kind).not.toBe('newlyHeld');
  });
  it('refuses a locked account and a vault short of the amount', () => {
    expect(addVaultAvailability(vaultReview({ vault: { blocker: { code: 1, opensAt: 0n }, spendable: 60n } }), A).kind).toBe('locked');
    expect(addVaultAvailability(vaultReview({ vault: { blocker: { code: 0, opensAt: 0n }, spendable: 10n } }), A).kind).toBe('short');
    expect(addBlockers(vaultReview({ vault: { blocker: { code: 1, opensAt: 0n }, spendable: 60n } }), A, copy, amt)).toEqual(['vaultPay.locked']);
  });
  it('takes one prompt and states no approval', () => {
    expect(addPromptCount(vaultReview())).toBe(1);
    const c = addReceipt(vaultReview(), null, copy).consequences.map(String);
    expect(c).toContain('vaultPay.receiptNote');
    expect(c).not.toContain('addColl.approvalBack');
  });
  it('reopens when the source or the vault changes', () => {
    expect(addChanged(review, { ...review, source: 'vault' }, copy)).toBe('vaultPay.changed');
    expect(addChanged(vaultReview(), vaultReview({ vault: { blocker: { code: 1, opensAt: 0n }, spendable: 60n } }), copy)).toBe('vaultPay.changed');
  });
});
