import { decodeFunctionData, encodeErrorResult, parseAbi, type Abi } from 'viem';
import { describe, expect, it } from 'vitest';
import { MulticallFacetABI } from '@vaipakam/contracts/abis';
import { OPEN } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { PAYOFF_WINDOW_SECONDS } from './payoff';
import {
  earliestGracePart,
  offersRepayAll,
  partsStillHeld,
  partResults,
  refusedParts,
  repayAllBlockers,
  repayAllCall,
  repayAllChanged,
  repayAllProbeCall,
  repayAllPrompts,
  repayAllPutBackPrompts,
  sharedMoment,
  type RepayAllPart,
  type RepayAllReview,
} from './repayAll';
import { repayAllReceipt } from './repayAllReceipt';

const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}:${Object.values(v).join('|')}` } as never;
const A = '0x00000000000000000000000000000000000000aa' as const;
const B = '0x00000000000000000000000000000000000000bb' as const;
const T = '0x00000000000000000000000000000000000000cc' as const;

const part = (loanId: bigint, now: bigint, atBy: bigint): RepayAllPart => ({
  loanId,
  loan: { status: 0, principal: 100n, principalAsset: T, useFullTermInterest: false, borrowerTokenId: 7n, collateralAsset: T, collateralAssetType: 0, collateralAmount: 50n, collateralTokenId: 0n, collateralQuantity: 0n } as unknown as LoanDetails,
  lenderHolder: B,
  borrowerHolder: A,
  graceEnd: 9_000n,
  repayWindow: 'beforeGraceEnd',
  maturity: 8_000n,
  borrowerLock: 0,
  swapOrderDead: null,
  orderGivesWay: null,
  refinance: { offerId: 0n, live: false },
  now,
  atBy,
  verdict: OPEN,
});

const review: RepayAllReview = {
  identity: '1:0xaa',
  borrowingId: 3n,
  owner: A,
  asset: T,
  parts: [part(7n, 101n, 103n), part(8n, 202n, 205n)],
  unread: [],
  chainNow: 1_000n,
  chainReadAt: 0,
  by: 2_800n,
  capped: false,
  totalNow: 303n,
  totalBy: 308n,
  balance: 400n,
  allowance: 0n,
  approvalSteps: 1,
  dryRun: { kind: 'asked', results: [{ loanId: 7n, refusal: null }, { loanId: 8n, refusal: null }] },
  readAt: 1,
};
const short = (s: bigint) => `short ${s}`;

describe('sharedMoment', () => {
  it('reads every part at the usual window ahead when no grace end is nearer', () => {
    expect(sharedMoment(1_000n, [100_000n, null], null)).toEqual({ by: 1_000n + BigInt(PAYOFF_WINDOW_SECONDS), capped: false });
  });
  it('cuts the moment to the earliest grace end among the parts', () => {
    expect(sharedMoment(1_000n, [1_500n, 1_200n, null], null)).toEqual({ by: 1_200n, capped: true });
  });
  it('never reads before the chain’s time', () => {
    expect(sharedMoment(1_000n, [900n], null)).toEqual({ by: 1_000n, capped: true });
  });
  it('keeps an earlier moment far enough ahead, and moves one that came too close', () => {
    expect(sharedMoment(1_000n, [null], { by: 2_000n, capped: false })).toEqual({ by: 2_000n, capped: false });
    expect(sharedMoment(1_000n, [null], { by: 1_100n, capped: false })).toEqual({ by: 1_000n + BigInt(PAYOFF_WINDOW_SECONDS), capped: false });
    // A part whose grace ends before the kept moment cuts it.
    expect(sharedMoment(1_000n, [1_200n], { by: 2_800n, capped: false })).toEqual({ by: 1_200n, capped: true });
  });
  it('keeps a capped moment only while it is still the earliest grace end', () => {
    expect(sharedMoment(1_000n, [1_200n], { by: 1_200n, capped: true })).toEqual({ by: 1_200n, capped: true });
    expect(sharedMoment(1_000n, [1_300n], { by: 1_200n, capped: true })).toEqual({ by: 1_300n, capped: true });
  });
});

describe('the batch', () => {
  const MC = MulticallFacetABI as Abi;
  it('sends every part as repayLoan, required to succeed, in the borrowing’s order', () => {
    const c = repayAllCall([7n, 8n]);
    expect(c.functionName).toBe('multicall');
    expect(c.args[0].map((x) => x.allowFailure)).toEqual([false, false]);
    const repay = parseAbi(['function repayLoan(uint256 loanId)']);
    expect(c.args[0].map((x) => decodeFunctionData({ abi: repay, data: x.callData }).args[0])).toEqual([7n, 8n]);
    expect(MC.some((i) => i.type === 'function' && i.name === 'multicall')).toBe(true);
  });
  it('probes the same calls, each allowed to fail on its own', () => {
    const p = repayAllProbeCall([7n, 8n]);
    expect(p.args[0].map((x) => x.allowFailure)).toEqual([true, true]);
    expect(p.args[0].map((x) => x.callData)).toEqual(repayAllCall([7n, 8n]).args[0].map((x) => x.callData));
  });
  it('names each part’s answer, and the first refused part stops the transaction', () => {
    const data = encodeErrorResult({ abi: parseAbi(['error LoanNotActive()']), errorName: 'LoanNotActive' });
    const results = partResults([7n, 8n, 9n], [
      { success: true, returnData: '0x' },
      { success: false, returnData: data },
      { success: false, returnData: '0x' },
    ]);
    expect(results[0]!.refusal).toBeNull();
    const refused = refusedParts({ kind: 'asked', results });
    expect(refused.map((x) => x.loanId)).toEqual([8n, 9n]);
  });
  it('states a part the batch gave no answer for as refused', () => {
    expect(partResults([7n], [])[0]!.refusal).not.toBeNull();
  });
});

describe('repayAllBlockers', () => {
  it('passes a review every part of which the dry run accepted', () => {
    expect(repayAllBlockers(review, A, copy, short)).toEqual([]);
  });
  it('serves only the borrowing’s owner, and only two or more parts', () => {
    expect(repayAllBlockers(review, B, copy, short)).toEqual(['repayAll.notOwner']);
    expect(repayAllBlockers({ ...review, parts: [review.parts[0]!] }, A, copy, short)).toEqual(['repayAll.onePart']);
  });
  it('names a part it could not read, and each part the rule refuses', () => {
    expect(repayAllBlockers({ ...review, unread: [9n] }, A, copy, short)).toEqual(['repayAll.partUnread:9']);
    const closed = { ...OPEN, state: 'closed' as const, refusals: [{ code: 'X', reason: 'past grace', reopensAt: null, remedy: null }] };
    expect(repayAllBlockers({ ...review, parts: [review.parts[0]!, { ...review.parts[1]!, verdict: closed }] }, A, copy, short)).toEqual(['repayAll.partStops:8|past grace']);
  });
  it('names the shortfall against the total now', () => {
    expect(repayAllBlockers({ ...review, balance: 300n }, A, copy, short)).toEqual(['short 3']);
  });
  it('names the part the dry run refused', () => {
    const dry = { kind: 'asked' as const, results: [{ loanId: 7n, refusal: null }, { loanId: 8n, refusal: { code: 'Paused', reason: 'paused', reopensAt: null, remedy: null } }] };
    expect(repayAllBlockers({ ...review, dryRun: dry }, A, copy, short)).toEqual(['repayAll.partStops:8|paused']);
  });
  it('lets a review whose dry run waits for the approval through', () => {
    expect(repayAllBlockers({ ...review, dryRun: { kind: 'after-approval' } }, A, copy, short)).toEqual([]);
  });
});

describe('repayAllChanged', () => {
  it('does not count the figures now growing as a change', () => {
    const next = { ...review, totalNow: 305n, parts: review.parts.map((p) => ({ ...p, now: p.now + 1n })) };
    expect(repayAllChanged(review, next, copy)).toBeNull();
  });
  it('reopens on a different set of parts', () => {
    expect(repayAllChanged(review, { ...review, parts: [review.parts[0]!] }, copy)).toBe('repayAll.changedParts');
  });
  it('reopens on a part’s figure at the moment, its loan, its holders or its refinance request', () => {
    const at = (f: (p: RepayAllPart) => RepayAllPart) => ({ ...review, parts: [review.parts[0]!, f(review.parts[1]!)] });
    expect(repayAllChanged(review, at((p) => ({ ...p, atBy: p.atBy + 1n })), copy)).toBe('repay.changedPayoff');
    expect(repayAllChanged(review, at((p) => ({ ...p, atBy: p.atBy - 1n, maturity: p.maturity! + 1n, graceEnd: p.graceEnd! + 1n, lenderHolder: null })), copy)).toBeNull();
    expect(repayAllChanged(review, at((p) => ({ ...p, loan: { ...p.loan, collateralAmount: 1n } })), copy)).toBe('repay.changedLoan');
    expect(repayAllChanged(review, at((p) => ({ ...p, borrowerHolder: B })), copy)).toBe('repay.changedHolders');
    expect(repayAllChanged(review, at((p) => ({ ...p, refinance: { offerId: 4n, live: true } })), copy)).toBe('repay.changedHolders');
  });
  it('reopens on the funds or on a different dry-run answer', () => {
    expect(repayAllChanged(review, { ...review, allowance: 1n }, copy)).toBe('repay.changedFunds');
    expect(repayAllChanged(review, { ...review, dryRun: { kind: 'after-approval' } }, copy)).toBe('repay.changedVerdict');
  });
});

describe('offersRepayAll', () => {
  it('offers the owner of a borrowing with two or more running parts', () => {
    expect(offersRepayAll({ kind: 'borrowing', borrowingId: 3n, owner: A, running: 2 }, A)).toBe(true);
    expect(offersRepayAll({ kind: 'borrowing', borrowingId: 3n, owner: A, running: 1 }, A)).toBe(false);
    expect(offersRepayAll({ kind: 'borrowing', borrowingId: 3n, owner: A, running: 2 }, B)).toBe(false);
    expect(offersRepayAll({ kind: 'none' }, A)).toBe(false);
    expect(offersRepayAll(null, A)).toBe(false);
  });
});

const NET = { chainId: 84532, name: 'Base Sepolia' };

describe('repayAllReceipt', () => {
  it('states every part, the totals, the approval and that it is all or none', () => {
    const r = repayAllReceipt(review, null, copy, NET);
    expect(r.rows.filter((x) => x.label.startsWith('repayAll.rowPart')).map((x) => x.value)).toEqual([
      { kind: 'amount', asset: T, amount: 101n },
      { kind: 'amount', asset: T, amount: 202n },
    ]);
    expect(r.rows.find((x) => x.label === 'repay.rowNow')!.value).toEqual({ kind: 'amount', asset: T, amount: 303n });
    expect(r.rows.find((x) => x.label.startsWith('repay.rowBy'))!.value).toEqual({ kind: 'amount', asset: T, amount: 308n });
    // Every part names its own collateral and the position that collects it.
    expect(r.rows.filter((x) => x.label.startsWith('repayAll.rowCollateralOf')).every((x) => x.binding)).toBe(true);
    expect(r.rows.filter((x) => x.label.startsWith('repayAll.rowCollateralOf'))).toHaveLength(2);
    expect(r.consequences[0]).toBe('repayAll.allOrNone');
    expect(r.prompts).toBe(repayAllPrompts(review));
    expect(r.afterPrompts).toBe(repayAllPutBackPrompts(review));
  });
  it('says when the dry run waits for the approval', () => {
    expect(repayAllReceipt({ ...review, dryRun: { kind: 'after-approval' } }, null, copy, NET).consequences).toContain('repayAll.checkedAfterApproval');
  });
});

describe('earliestGracePart', () => {
  const at = (loanId: bigint, maturity: bigint | null, graceEnd: bigint | null) => ({ ...part(loanId, 1n, 1n), maturity, graceEnd });
  it('is the in-grace part whose grace ends first', () => {
    const parts = [at(1n, 100n, 900n), at(2n, 50n, 500n), at(3n, 5_000n, 400n), at(4n, null, null)];
    expect(earliestGracePart({ parts, chainNow: 600n })?.loanId).toBe(2n);
  });
  it('is null when no part is past maturity', () => {
    expect(earliestGracePart({ parts: [at(1n, 700n, 900n)], chainNow: 600n })).toBeNull();
  });
});

describe('partsStillHeld', () => {
  const client = (owner: string, ids: bigint[], dropped: bigint[] = []) =>
    ({
      readContract: async ({ functionName, args, blockNumber }: { functionName: string; args: readonly bigint[]; blockNumber?: bigint }) => {
        expect(blockNumber).toBe(42n);
        if (functionName === 'getBorrowing') return { owner, lendingAsset: T };
        if (functionName === 'getBorrowingLoans') return ids;
        return dropped.includes(args[1]!) ? 1 : 0;
      },
    }) as never;
  it('holds while the payer owns the borrowing and every part still counts', async () => {
    expect(await partsStillHeld(client(A, [7n, 8n]), T, 3n, A, [7n, 8n], 42n)).toBe(true);
  });
  it('fails when a part left the borrowing or the owner changed', async () => {
    expect(await partsStillHeld(client(A, [7n, 8n], [8n]), T, 3n, A, [7n, 8n], 42n)).toBe(false);
    expect(await partsStillHeld(client(B, [7n, 8n]), T, 3n, A, [7n, 8n], 42n)).toBe(false);
  });
});
