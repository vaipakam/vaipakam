import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { describe, expect, it } from 'vitest';
import { VaultAssetRepayFacetABI } from '@vaipakam/contracts/abis';
import type { TakeBackReview } from '../collateral/takeBackReview';
import { OPEN } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import type { LiveLoanRow } from '../positions/model';
import { canMove } from './movable';
import { soldAndRepaid } from './moveLog';
import { askedPrincipal, leastOut, moveKind, parseBelow, repayShare, runOn } from './movePlan';
import { moveReceipt } from './moveReceipt';
import { moveBlockers, moveCall, agreedLeast, keepsShare, moveChanged, type MoveReview, type MoveSale } from './moveReview';

const A = '0x00000000000000000000000000000000000000aa' as const;
const B = '0x00000000000000000000000000000000000000bb' as const;
const C = '0x00000000000000000000000000000000000000cc' as const;
const ME = '0x00000000000000000000000000000000000000ee' as const;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => (v?.ready ? `${k}#${v.ready}` : v?.reason ? `${k}#${v.reason}` : v?.loan ? `${v.loan}|${v.what}` : v?.id ? `${k}#${v.id}` : k) } as never;
const amount = (v: bigint) => v.toString();
const refusal = { code: 'X', reason: 'why', reopensAt: null, remedy: null };

const plain = { enabled: false, locked: false, delaySeconds: 0, requireCosign: false, retired: false, controller: '0x0000000000000000000000000000000000000000' as const };
const loan = (id: bigint, over: object = {}) =>
  ({ id, status: 0, assetType: 0, collateralAssetType: 0, collateralAsset: A, collateralAmount: 100n, principal: 1_000n, principalAsset: B, borrowerTokenId: id, interestRateBps: 500n, ...over }) as unknown as LoanDetails;
const from: TakeBackReview = {
  identity: 'i', loanId: 1n, amount: 5n, loan: loan(1n), borrowerHolder: ME, borrowerLock: 0, swapOrderDead: null, orderGivesWay: null, paused: false, refinanceLive: false, collateralLiquid: true,
  maxWithdrawable: 20n, hold: null, healthFactor: 2n * 10n ** 18n, ltvBps: 4_000n, protection: plain, route: 'credit', vault: ME, amountCheck: { ok: true }, dryRun: null, verdict: OPEN, readAt: 1,
};
const add: MoveReview = {
  identity: 'i', draft: { from: 1n, to: 2n, amount: 5n, belowBps: null }, kind: 'add', from,
  to: { loan: loan(2n), healthFactor: 2n * 10n ** 18n, ltvBps: 4_000n, change: null }, ready: null, sale: null, dryRun: null, asked: true, readAt: 1,
};
const sale: MoveSale = { expected: 600n, least: 594n, leastNow: 594n, share: { full: false, principal: 580n }, charge: 10n, payoff: 1_020n, partRefusal: null, opensAt: null, quote: { route: 'found', calls: [] } as never };
const sell: MoveReview = { ...add, kind: 'repay', draft: { ...add.draft, belowBps: 100 }, to: { ...add.to, loan: loan(2n, { collateralAsset: C }) }, sale };
const stops = (r: MoveReview) => moveBlockers(r, copy, amount);

describe('the rules of a move', () => {
  it('adds the same token, sells a different one, and names a pair it has no step for', () => {
    expect(moveKind({ collateralAsset: A }, { collateralAsset: A, principalAsset: B })).toBe('add');
    expect(moveKind({ collateralAsset: A }, { collateralAsset: C, principalAsset: B })).toBe('repay');
    expect(moveKind({ collateralAsset: A }, { collateralAsset: C, principalAsset: A })).toBe('lending');
  });
  it('takes a percentage up to the platform’s limit, and nothing for an empty field', () => {
    expect(parseBelow('', 300)).toEqual({ ok: false, error: 'empty' });
    expect(parseBelow('1.5', 300)).toEqual({ ok: true, bps: 150 });
    expect(parseBelow('0', 300)).toEqual({ ok: true, bps: 0 });
    expect(parseBelow('3.01', 300)).toEqual({ ok: false, error: 'over' });
    expect(parseBelow('1.234', 300)).toEqual({ ok: false, error: 'invalid' });
    expect(parseBelow('100', null)).toEqual({ ok: false, error: 'invalid' });
    expect(leastOut(10_000n, 150)).toBe(9_850n);
  });
  it('pays the whole loan only when the least covers it with the interest still to run', () => {
    const i = { principal: 10n ** 18n, rateBps: 500n, payoff: 11n * 10n ** 17n, charge: 10n ** 17n };
    const margin = runOn(i.principal, i.rateBps);
    expect(repayShare({ ...i, least: i.payoff + margin })).toEqual({ full: true });
    const part = repayShare({ ...i, least: i.payoff + margin - 1n });
    expect(part).toMatchObject({ full: false });
    expect(part && !part.full && part.principal < i.principal).toBe(true);
  });
  it('repays principal only with what is left after the interest', () => {
    const i = { principal: 10n ** 18n, rateBps: 500n, payoff: 11n * 10n ** 17n, charge: 100n };
    expect(repayShare({ ...i, least: 100n })).toBeNull();
    const margin = runOn(i.principal, i.rateBps);
    expect(repayShare({ ...i, least: 100n + margin + 7n })).toEqual({ full: false, principal: 7n });
    expect(askedPrincipal(5n * 10n ** 18n, i.principal)).toBe(i.principal - 1n);
  });
  it('is offered only with two open token borrowings, one of them running', () => {
    const row = (id: bigint, over: object = {}, borrowerSide = true) => ({ loan: loan(id, over), borrowerSide }) as unknown as LiveLoanRow;
    expect(canMove([row(1n)])).toBe(false);
    expect(canMove([row(1n), row(2n)])).toBe(true);
    expect(canMove([row(1n), row(2n, {}, false)])).toBe(false);
    expect(canMove([row(1n), row(2n, { collateralAssetType: 1 })])).toBe(false);
    expect(canMove([row(1n, { status: 4 }), row(2n, { status: 4 })])).toBe(false);
  });
});

describe('what stops a move', () => {
  it('is nothing when both loans, the account and the dry run allow it', () => {
    expect(stops(add)).toEqual([]);
    expect(stops(sell)).toEqual([]);
  });
  it('names the same loan twice, and a pair it has no step for', () => {
    expect(stops({ ...add, draft: { ...add.draft, to: 1n } })).toEqual(['move.sameLoan']);
    expect(stops({ ...add, kind: 'lending' })).toEqual(['move.lendingToken']);
  });
  it('keeps the first loan’s own limit', () => {
    expect(stops({ ...add, from: { ...from, amountCheck: { ok: false, why: 'over-limit' } } })).toEqual(['takeBack.overLimit']);
  });
  it('asks a protected account for two steps unless enough is ready now', () => {
    const guarded = { ...from, protection: { ...plain, enabled: true, delaySeconds: 86_400 } };
    expect(stops({ ...add, from: guarded, ready: 4n })).toEqual(['move.twoSteps#4', 'move.twoStepsHow']);
    expect(stops({ ...add, from: guarded, ready: 5n })).toEqual([]);
    expect(stops({ ...sell, from: guarded, ready: 4n })).toEqual(['move.saleNotReady#4']);
    expect(stops({ ...sell, from: guarded, ready: 5n })).toEqual([]);
    expect(stops({ ...add, from: guarded, ready: 'unread' })).toEqual(['move.protectionUnread']);
    expect(stops({ ...add, from: { ...guarded, protection: { ...guarded.protection, locked: true } }, ready: 5n })).toEqual(['move.locked']);
  });
  it('names each thing a sale lacks', () => {
    const s = (over: Partial<MoveSale>) => stops({ ...sell, sale: { ...sale, ...over } });
    expect(s({ expected: null })).toEqual(['move.unpriced']);
    expect(s({ share: null })).toEqual(['move.tooLittle']);
    expect(s({ partRefusal: refusal })).toEqual(['move.notWhole', 'why']);
    expect(s({ opensAt: 0 })).toEqual(['move.heldNoTime']);
    expect(s({ opensAt: 1_900_000_000 })).toEqual(['move.heldUntil']);
    expect(s({ quote: null })).toEqual(['move.dryRunUnread']);
  });
  it('is not offered on a dry run that refused, was not read or was not asked', () => {
    expect(stops({ ...add, dryRun: refusal })).toEqual(['move.dryRunRefused#why']);
    expect(stops({ ...add, dryRun: 'unread' })).toEqual(['move.dryRunUnread']);
    expect(stops({ ...add, asked: false })).toEqual(['move.dryRunUnread']);
  });
});

describe('the move itself', () => {
  it('sends both halves as one all-or-nothing call', () => {
    const call = moveCall(add, 0n);
    expect(call.functionName).toBe('multicall');
    const steps = call.args[0] as readonly { allowFailure: boolean }[];
    expect(steps).toHaveLength(2);
    expect(steps.every((x) => x.allowFailure === false)).toBe(true);
    expect((moveCall(sell, 9n).args[0] as readonly unknown[]).length).toBe(2);
  });
  it('sends no sale without a route or a share', () => {
    expect(() => moveCall({ ...sell, sale: { ...sale, share: null } }, 9n)).toThrow();
    expect(() => moveCall({ ...sell, sale: { ...sale, quote: null } }, 9n)).toThrow();
    expect(() => moveCall({ ...add, kind: 'lending' }, 9n)).toThrow();
  });
  it('reopens the review on either loan or the agreed least, not on prices', () => {
    expect(moveChanged(sell, { ...sell, sale: { ...sale, expected: 500n, payoff: 1_030n } }, copy)).toBeNull();
    expect(moveChanged(sell, { ...sell, to: { ...sell.to, loan: loan(2n, { collateralAsset: C, principal: 900n }) } }, copy)).toBe('repay.changedLoan');
    expect(moveChanged(sell, { ...sell, sale: { ...sale, least: 590n } }, copy)).toBe('move.changedSale');
    expect(moveChanged(add, { ...add, from: { ...from, loan: loan(1n, { collateralAmount: 90n }) } }, copy)).toBe('repay.changedLoan');
  });
});

describe('the least while a price moves', () => {
  it('is never lowered, and rises with the price', () => {
    expect(agreedLeast(sell, 594n)).toBe(594n);
    expect(agreedLeast(sell, 500n)).toBe(594n);
    expect(agreedLeast(sell, 600n)).toBe(600n);
    expect(agreedLeast(null, 500n)).toBe(500n);
    // A read without a price keeps it too, for the read after that.
    expect(agreedLeast(sell, 0n)).toBe(594n);
  });
  it('is not lowered by a refusal, which says how to accept less', () => {
    const refused = { ...sell, dryRun: refusal, sale: { ...sale, leastNow: 500n } };
    expect(agreedLeast(refused, 400n)).toBe(594n);
    expect(stops(refused)).toEqual(['move.dryRunRefused#why', 'move.leastKept']);
  });
  it('keeps what it pays only while the protocol accepts it for the same loan', () => {
    expect(keepsShare(sell, 594n, 1_000n)).toBe(true);
    expect(keepsShare(sell, 600n, 1_000n)).toBe(false);
    expect(keepsShare(sell, 594n, 900n)).toBe(false);
    expect(keepsShare({ ...sell, dryRun: refusal }, 594n, 1_000n)).toBe(false);
    expect(keepsShare({ ...sell, asked: false }, 594n, 1_000n)).toBe(false);
  });
});

describe('the receipt', () => {
  const value = (r: MoveReview, label: string) => moveReceipt(r, copy).rows.find((x) => x.label === label)?.value;
  it('states both loans after a move of the same token', () => {
    expect(value(add, 'move.loan#1|addColl.rowAfter')).toEqual({ kind: 'amount', asset: A, amount: 95n });
    expect(value(add, 'move.loan#2|addColl.rowAfter')).toEqual({ kind: 'amount', asset: A, amount: 105n });
    expect(moveReceipt(add, copy).consequences).not.toContain('move.seen');
  });
  it('states what is sold, the least and what it pays, in the token owed', () => {
    expect(value(sell, 'move.rowSold')).toEqual({ kind: 'amount', asset: A, amount: 5n });
    expect(value(sell, 'move.rowLeast')).toEqual({ kind: 'amount', asset: B, amount: 594n });
    expect(value(sell, 'move.rowPrincipalPaid')).toEqual({ kind: 'amount', asset: B, amount: 580n });
    expect(moveReceipt(sell, copy).consequences).toContain('move.seen');
  });
  it('says a full repayment closes the loan', () => {
    expect(value({ ...sell, sale: { ...sale, share: { full: true } } }, 'move.loan#2|move.rowAfterFull')).toEqual({ kind: 'text', text: 'move.closed' });
  });
});

describe('soldAndRepaid', () => {
  const abi = VaultAssetRepayFacetABI as Abi;
  const event = abi.find((x) => x.type === 'event' && x.name === 'RepaidWithVaultAsset') as unknown as { inputs: { name: string; type: string; indexed: boolean }[] };
  const given: Record<string, unknown> = { loanId: 2n, sold: 5n, received: 600n, repaid: 590n, leftover: 10n, full: false };
  const fill = (i: { name: string; type: string }) => given[i.name] ?? (i.type === 'address' ? ME : i.type === 'bool' ? false : 0n);
  const log = (address: `0x${string}`): Log => {
    const args = Object.fromEntries(event.inputs.filter((i) => i.indexed).map((i) => [i.name, fill(i)]));
    const rest = event.inputs.filter((i) => !i.indexed);
    return { address, topics: encodeEventTopics({ abi, eventName: 'RepaidWithVaultAsset', args }), data: encodeAbiParameters(rest, rest.map(fill)) } as unknown as Log;
  };
  it('reads this loan’s sale from the protocol only', () => {
    expect(soldAndRepaid([log(C)], C, 2n)).toEqual({ sold: 5n, received: 600n, repaid: 590n, leftover: 10n, full: false });
    expect(soldAndRepaid([log(C)], C, 3n)).toBeNull();
    expect(soldAndRepaid([log(B)], C, 2n)).toBeNull();
  });
});
