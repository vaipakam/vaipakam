import { describe, expect, it } from 'vitest';
import { OPEN } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { claimDestination, loanClaimReceipt } from './loanClaimReceipt';
import { loanClaimBlockers, loanClaimChanged, type LoanClaimReview } from './loanClaimReview';

const A = '0x00000000000000000000000000000000000000aa' as const;
const copy = { text: (k: string) => k, format: (k: string) => k } as never;
const on = { enabled: true, locked: false, delaySeconds: 3600, requireCosign: false, retired: false, controller: '0x0000000000000000000000000000000000000000' as const };

const review: LoanClaimReview = {
  identity: '1:0xaa',
  loanId: 7n,
  side: 'borrower',
  loan: { status: 1, assetType: 0, principalAsset: A, collateralAsset: A, lender: A, borrower: A, lenderTokenId: 1n, borrowerTokenId: 2n } as unknown as LoanDetails,
  holder: A,
  manager: A,
  managed: null,
  paused: false,
  claim: null,
  call: 'claimAsBorrower',
  lanes: [{ kind: 'row', asset: A, assetType: 0, tokenId: 0n, amount: 5n }],
  sellersShare: null,
  protection: { ...on, enabled: false },
  route: 'wallet',
  frozen: null,
  dryRun: null,
  verdict: OPEN,
  readAt: 1,
};
const lines = (r: LoanClaimReview) => loanClaimReceipt(r, null, copy).consequences.map(String);

describe('loanClaimReceipt payout route', () => {
  it('pays the wallet with no route note when the mode is off', () => {
    expect(claimDestination(review, copy)).toBe('loanClaim.toWallet');
    expect(lines(review).some((l) => l.startsWith('payout.'))).toBe(false);
  });
  it('states a queued payout, its secondary signer and a full queue with the shared words', () => {
    const queued: LoanClaimReview = { ...review, protection: { ...on, requireCosign: true }, route: 'queued' };
    expect(claimDestination(queued, copy)).toBe('payout.toQueuedCosign');
    expect(lines(queued)).toEqual(expect.arrayContaining(['payout.queuedNote', 'payout.cosignNote', 'loanClaim.queueFullNote']));
  });
  it('states the vault, a locked account and an unread mode', () => {
    expect(claimDestination({ ...review, protection: on, route: 'vault' }, copy)).toBe('payout.toVault');
    expect(lines({ ...review, protection: { ...on, locked: true }, route: 'held' })).toContain('payout.heldNote');
    const unread: LoanClaimReview = { ...review, protection: null, route: 'unknown' };
    expect(claimDestination(unread, copy)).toBeNull();
    expect(lines(unread)).toContain('payout.protectionUnread');
  });
  it('reopens when a queued payout’s signer requirement changes', () => {
    const queued: LoanClaimReview = { ...review, protection: on, route: 'queued' };
    expect(loanClaimChanged(queued, { ...queued, protection: { ...on, requireCosign: true } }, copy)).toBe('payout.changed');
    expect(loanClaimChanged(queued, queued, copy)).toBeNull();
  });
});

describe('loanClaimReceipt payout amount', () => {
  const amountRow = (r: LoanClaimReview) => loanClaimReceipt(r, null, copy).rows.find((x) => x.label === 'loanClaim.rowReceive')?.value;
  const open = { asset: A, amount: 0n, claimed: false, assetType: 0, tokenId: 0n, quantity: 0n, heldForLender: 0n, hasRentalNftReturn: false, parts: [], waits: null };
  it('states an unread claim as unknown, never as zero', () => {
    expect(amountRow({ ...review, claim: null, lanes: [] })?.kind).toBe('unknown');
  });
  it('states zero only for a claim read open with nothing in it', () => {
    expect(amountRow({ ...review, claim: open, lanes: [] })).toEqual({ kind: 'text', text: 'loanClaim.zeroClaim' });
    expect(amountRow({ ...review, claim: { ...open, claimed: true }, lanes: [] })).toBeUndefined();
  });
});

describe('loanClaimReceipt payouts that move on their own', () => {
  const lane = (kind: 'basketRest' | 'basketSlice') => ({ kind, asset: A, assetType: 0, tokenId: 0n, amount: 4n });
  it('says on either side that a payout whose token refuses stays recorded and keeps the position open', () => {
    expect(lines({ ...review, lanes: [lane('basketRest')] })).toContain('loanClaim.partsNote');
    expect(lines({ ...review, side: 'lender', lanes: [lane('basketSlice')] })).toContain('loanClaim.partsNote');
  });
});

describe('loanClaimReceipt for an account the reader manages', () => {
  const managed: LoanClaimReview = { ...review, manager: '0x00000000000000000000000000000000000000bb', managed: A, route: 'credit' };
  it('names the account first and its vault as the place, never the reader’s own', () => {
    const receipt = loanClaimReceipt(managed, null, copy);
    expect(receipt.rows[0]).toMatchObject({ label: 'loanClaim.rowFor', value: { kind: 'text', text: 'loanClaim.forManaged' } });
    expect(claimDestination(managed, copy)).toBe('payout.toCreditManaged');
    expect(receipt.consequences).toEqual(expect.arrayContaining(['payout.creditManagedNote', 'loanClaim.mCloses']));
    expect(receipt.consequences).not.toContain('payout.creditNote');
    expect(receipt.rows.map((x) => x.label)).toContain('loanClaim.mLaneCollateral');
  });
  it('reopens when another wallet comes to manage the holder', () => {
    expect(loanClaimChanged(managed, { ...managed, manager: A }, copy)).toBe('repay.changedHolders');
  });
});

describe('loanClaimReceipt seller share', () => {
  const lender: LoanClaimReview = { ...review, side: 'lender' };
  const sellers = (r: LoanClaimReview) => loanClaimReceipt(r, null, copy).rows.find((x) => x.label === 'loanClaim.rowSellers')?.value;
  it('states an unread seller share as unknown, with what it may take', () => {
    expect(sellers(lender)?.kind).toBe('unknown');
    expect(lines(lender)).toContain('loanClaim.sellersUnreadNote');
  });
  it('says nothing of sellers owed nothing, and nothing on the borrower side', () => {
    expect(sellers({ ...lender, sellersShare: 0n })).toBeUndefined();
    expect(lines({ ...lender, sellersShare: 0n })).not.toContain('loanClaim.sellersUnreadNote');
    expect(sellers(review)).toBeUndefined();
  });
});

describe('loanClaimBlockers frozen refusals (RB-FROZEN)', () => {
  const refused = (code: string) => ({ code, reason: 'raw', reopensAt: null, remedy: null });
  it('says a dry-run sanctions refusal in the frozen-proceeds words', () => {
    expect(loanClaimBlockers({ ...review, dryRun: refused('SanctionedAddress') }, copy)).toEqual(['frozen.claimRecorded']);
    expect(loanClaimBlockers({ ...review, dryRun: refused('SanctionsOracleUnavailable') }, copy)).toEqual(['frozen.claimRecordedOutage']);
    expect(loanClaimBlockers({ ...review, dryRun: refused('EnforcedPause') }, copy)).toEqual(['repay.dryRunRefused']);
  });
  it('reopens the review when the wallet’s standing changed', () => {
    expect(loanClaimChanged(review, { ...review, frozen: 'flagged' }, copy)).toBe('repay.changedVerdict');
  });
});

describe('loanClaimReceipt while the final payment waits with its payer', () => {
  const claim = { asset: A, amount: 9n, claimed: false, assetType: 0, tokenId: 0n, quantity: 0n, heldForLender: 0n, hasRentalNftReturn: false, parts: [], waits: { finalPayment: true, toBeShared: true, openPayments: 2n } };
  const lender: LoanClaimReview = { ...review, side: 'lender', claim, lanes: [{ kind: 'row', asset: A, assetType: 0, tokenId: 0n, amount: 9n }] };
  it('states a shared payment as unknown and says what waits', () => {
    expect(loanClaimReceipt(lender, null, copy).rows.find((x) => x.label === 'loanClaim.laneLender')?.value.kind).toBe('unknown');
    expect(lines(lender)).toEqual(expect.arrayContaining(['loanClaim.waitsFinal', 'loanClaim.waitsShared', 'loanClaim.waitsOpen']));
  });
  it('names a later claim as collecting what is left, and reopens when what waits changes', () => {
    expect(loanClaimReceipt({ ...lender, claim: { ...claim, claimed: true } }, null, copy).title).toContain('loanClaim.titleRest');
    expect(loanClaimChanged(lender, { ...lender, claim: { ...claim, waits: null } }, copy)).toBe('loanClaim.changedPayout');
  });
});
