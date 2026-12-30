import { describe, expect, it } from 'vitest';
import { LOCK_SWAP_INTENT, repayOpen, repayVerdict, STATUS_ACTIVE, STATUS_FALLBACK_PENDING, type RepayInputs } from './repay';

const copy = { text: (k: string) => k, format: (k: string) => k } as never;
const PAYER = '0x00000000000000000000000000000000000000aa' as const;
const LENDER = '0x00000000000000000000000000000000000000bb' as const;

const base: RepayInputs = {
  status: STATUS_ACTIVE,
  assetType: 0,
  recordedLender: LENDER,
  lenderHolder: LENDER,
  graceEnd: 2_000n,
  repayWindow: 'byDate',
  chainNow: 1_000n,
  borrowerLock: 0,
};
const verdict = (over: Partial<RepayInputs>, payer: `0x${string}` = PAYER) => repayVerdict({ ...base, ...over }, payer, copy, 1);

describe('repayOpen', () => {
  const open = (over: Partial<Parameters<typeof repayOpen>[0]>) => repayOpen({ status: STATUS_ACTIVE, repayWindow: 'byDate', graceEnd: 2_000n, chainNow: 2_000n, ...over });
  it('goes by the grace end only where the network has no answer of its own', () => {
    expect(open({})).toBe(true);
    expect(open({ chainNow: 2_001n })).toBe(false);
  });
  it('follows the protocol past the grace end, and when it has closed', () => {
    expect(open({ repayWindow: 'waitsForPrice', chainNow: 9_999n })).toBe(true);
    expect(open({ repayWindow: 'fullOnly', chainNow: 9_999n })).toBe(true);
    expect(open({ repayWindow: 'closed', chainNow: 1n })).toBe(false);
  });
  it('sets no date for a loan in fallback, and is closed for an ended one', () => {
    expect(open({ status: STATUS_FALLBACK_PENDING, repayWindow: null, graceEnd: null })).toBe(true);
    expect(open({ status: 1 })).toBe(false);
  });
  it('does not guess while a fact is unread', () => {
    expect(open({ graceEnd: null })).toBeNull();
    expect(open({ repayWindow: null })).toBeNull();
    expect(open({ chainNow: null })).toBeNull();
  });
});

describe('repayVerdict', () => {
  it('is open for anyone but the lender on a running loan inside its grace period', () => {
    expect(verdict({}).state).toBe('open');
  });
  it('refuses the recorded lender and the current lender holder alike', () => {
    expect(verdict({}, LENDER).refusals[0]?.code).toBe('LenderCannotRepayOwnLoan');
    expect(verdict({ lenderHolder: PAYER }).refusals[0]?.code).toBe('LenderCannotRepayOwnLoan');
  });
  it('refuses a running loan past the end of its grace period, and names when it ended', () => {
    const v = verdict({ chainNow: 2_001n });
    expect(v.state).toBe('closed');
    expect(v.refusals[0]?.code).toBe('RepaymentPastGracePeriod');
  });
  it('takes the protocol’s own answer over the date, both ways', () => {
    expect(verdict({ repayWindow: 'waitsForPrice', chainNow: 9_999n }).state).toBe('open');
    expect(verdict({ repayWindow: 'closed', chainNow: 1n }).refusals[0]?.code).toBe('RepaymentPastGracePeriod');
    expect(verdict({ repayWindow: null }).state).toBe('unknown');
  });
  it('keeps a loan in fallback open past grace: a full repayment cures it', () => {
    expect(verdict({ status: STATUS_FALLBACK_PENDING, graceEnd: null, chainNow: 9_999n }).state).toBe('open');
  });
  it('holds while a swap-to-repay order is pending on the borrower position', () => {
    expect(verdict({ borrowerLock: LOCK_SWAP_INTENT }).refusals[0]?.code).toBe('LiveIntentCommit');
  });
  it('#4245 — says when the pending order can no longer fill, an unread verdict as unknown', () => {
    expect(verdict({ borrowerLock: LOCK_SWAP_INTENT, swapOrderDead: true }).refusals[0]?.reason).toBe('repay.swapOrderDead');
    expect(verdict({ borrowerLock: LOCK_SWAP_INTENT, swapOrderDead: false }).refusals[0]?.reason).toBe('repay.swapOrder');
    expect(verdict({ borrowerLock: LOCK_SWAP_INTENT, swapOrderDead: null }).refusals[0]?.reason).toBe('repay.swapOrderUnread');
    expect(verdict({ borrowerLock: LOCK_SWAP_INTENT }).refusals[0]?.reason).toBe('repay.swapOrder');
  });
  it('is held by the holder’s own order, not by one anyone posted in the grace period', () => {
    const at = (orderGivesWay: boolean | null) => verdict({ borrowerLock: LOCK_SWAP_INTENT, orderGivesWay });
    expect(at(true).state).toBe('open');
    expect(at(false).refusals[0]?.code).toBe('LiveIntentCommit');
    expect(at(null).state).toBe('unknown');
  });
  it('does not hold for a lender listing (repayment is never held by one)', () => {
    // LockReason.EarlyWithdrawalSale sits on the LENDER token; the borrower
    // token read here is unlocked, and a borrower-side prepay listing is no
    // hold on repayment either.
    expect(verdict({ borrowerLock: 3 }).state).toBe('open');
  });
  it('is unknown, never open, while an input it needs is unread', () => {
    expect(verdict({ lenderHolder: null }).state).toBe('unknown');
    expect(verdict({ borrowerLock: null }).state).toBe('unknown');
    expect(verdict({ graceEnd: null }).state).toBe('unknown');
  });
  it('has nothing to repay on an ended loan, and sends a rental to its own close', () => {
    expect(verdict({ status: 1 }).refusals[0]?.code).toBe('InvalidLoanStatus');
    expect(verdict({ assetType: 1 }).refusals[0]?.code).toBe('RentalNotHere');
  });
});
