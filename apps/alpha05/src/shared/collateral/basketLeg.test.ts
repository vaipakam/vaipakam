import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, type Abi, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { LOCK_SWAP_INTENT } from '../eligibility/repay';
import { isBasketLoan, type LoanDetails } from '../positions/loanView';
import { amountReason, checkLegAmount, legBlockers, legCall, legChanged, legMoved, legReceipt, measureLeg, readVaultSpendable, stepClosed, type BasketLegsRead, type LegAction, type LegReview } from './basketLeg';

type Hex = `0x${string}`;
const DIAMOND: Hex = '0x00000000000000000000000000000000000000e5';
const ME: Hex = '0x00000000000000000000000000000000000000c3';
const OTHER: Hex = '0x00000000000000000000000000000000000000d4';
const A: Hex = '0x00000000000000000000000000000000000000a1';
const C: Hex = '0x00000000000000000000000000000000000000a2';
const ZERO: Hex = '0x0000000000000000000000000000000000000000';
const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k} ${Object.values(v).join(' ')}` } as never;
const w = { symbol: (a: Hex) => a.slice(-2), amount: (_: Hex, v: bigint) => String(v), exact: (_: Hex, v: bigint) => String(v) };

const read = (over: Partial<BasketLegsRead> = {}): BasketLegsRead => ({
  loan: { id: 9n, status: 0 } as LoanDetails,
  legs: [{ asset: A, amount: 100n, max: 30n, hold: null }, { asset: C, amount: 50n, max: 0n, hold: null }],
  holder: ME,
  lock: 0,
  swapOrderDead: null,
  paused: false,
  refinanceLive: false,
  healthFactor: 17n * 10n ** 17n,
  ...over,
});
const review = (action: LegAction, over: Partial<LegReview> = {}): LegReview => ({
  identity: 'x', loanId: 9n, choice: { action, asset: A, amount: 10n }, read: read(), balance: action === 'back' ? null : 40n, allowance: action === 'wallet' ? 10n : null, approvalSteps: 0, vault: null, protection: null, dryRun: null, readAt: 0, ...over,
});
const blockers = (r: LegReview) => legBlockers(r, ME, String, copy);

describe('which step is open', () => {
  it('is the borrower position holder’s alone, while the loan runs', () => {
    for (const a of ['wallet', 'vault', 'back'] as const) {
      expect(stepClosed(read(), a, ME)).toBeNull();
      expect(stepClosed(read(), a, OTHER)).toBe('notHolder');
      expect(stepClosed(read({ loan: { status: 1 } as LoanDetails }), a, ME)).toBe('notActive');
      expect(stepClosed(read({ holder: null }), a, ME)).toBe('unread');
      expect(stepClosed(read({ lock: LOCK_SWAP_INTENT }), a, ME)).toBe('swapOrder');
    }
  });
  it('keeps adding open under a pause or a refinance request, and closes taking back', () => {
    expect(stepClosed(read({ paused: true, refinanceLive: true }), 'wallet', ME)).toBeNull();
    expect(stepClosed(read({ paused: null, refinanceLive: null }), 'vault', ME)).toBeNull();
    expect(stepClosed(read({ paused: true }), 'back', ME)).toBe('paused');
    expect(stepClosed(read({ refinanceLive: true }), 'back', ME)).toBe('refinance');
    expect(stepClosed(read({ paused: null }), 'back', ME)).toBe('unread');
  });
});

describe('the amount', () => {
  it('is more than nothing and within what is there', () => {
    expect(checkLegAmount('wallet', 0n, 5n)).toEqual({ code: 'zero' });
    expect(checkLegAmount('wallet', 5n, 5n)).toBeNull();
    expect(checkLegAmount('vault', 6n, 5n)).toEqual({ code: 'over', limit: 5n });
    expect(checkLegAmount('back', 1n, 0n)).toEqual({ code: 'nothing', hold: null });
    expect(checkLegAmount('back', 1n, null)).toEqual({ code: 'unread' });
  });
  it('names the place it is measured against', () => {
    expect(amountReason('wallet', { code: 'over', limit: 5n }, String, copy)).toBe('addColl.amountOver 5');
    expect(amountReason('vault', { code: 'over', limit: 5n }, String, copy)).toBe('basketLeg.overVault 5');
    expect(amountReason('back', { code: 'over', limit: 5n }, String, copy)).toBe('takeBack.overLimit 5');
  });
  it('spends from the vault no more than could be withdrawn, nor than a protected account has ready', async () => {
    const client = (own: bigint, ready: bigint) => ({ readContract: async ({ functionName }: { functionName: string }) => (functionName === 'withdrawableNow' ? own : ready) }) as unknown as PublicClient;
    expect(await readVaultSpendable(client(7n, 9n), DIAMOND, ME, A)).toBe(7n);
    expect(await readVaultSpendable(client(9n, 7n), DIAMOND, ME, A)).toBe(7n);
  });
});

describe('the review', () => {
  it('passes a step the protocol would take, and says what stops one', () => {
    for (const a of ['wallet', 'vault', 'back'] as const) expect(blockers(review(a))).toEqual([]);
    expect(blockers(review('wallet', { read: null }))).toEqual(['basketLeg.notBasket']);
    expect(blockers(review('wallet', { choice: { action: 'wallet', asset: OTHER, amount: 1n } }))).toEqual(['basketLeg.notHeld']);
    expect(blockers(review('back', { choice: { action: 'back', asset: C, amount: 1n } }))).toEqual(['basketLeg.nothingBack']);
    expect(blockers(review('vault', { balance: null }))).toEqual(['basketLeg.limitUnread']);
    expect(blockers(review('back', { dryRun: 'unread' }))).toEqual(['basketLeg.dryRunUnread']);
    expect(blockers(review('back', { dryRun: { code: 'SaleListingActive', reason: 'listed', reopensAt: null, remedy: null } }))).toEqual(['repay.dryRunRefused listed']);
    expect(blockers(review('wallet', { dryRun: 'after', approvalSteps: 1, allowance: 0n }))).toEqual([]);
  });
  it('states the asset before and after, and the others unchanged', () => {
    const value = (a: LegAction, label: string) => legReceipt(review(a), w, copy).rows.find((r) => r.label === label)?.value;
    expect(value('wallet', 'basketLeg.rowAfter a1')).toMatchObject({ asset: A, amount: 110n });
    expect(value('back', 'basketLeg.rowAfter a1')).toMatchObject({ asset: A, amount: 90n });
    expect(value('back', 'basketLeg.rowOther a2')).toMatchObject({ asset: C, amount: 50n });
    const out = (a: LegAction) => legReceipt(review(a), w, copy).rows.some((r) => r.movesOut);
    expect([out('wallet'), out('vault'), out('back')]).toEqual([true, false, false]);
    expect(legReceipt(review('vault'), w, copy).consequences).toContain('basketLeg.fromVault');
  });
  it('reopens on a change to the loan or its holder, not on a price move', () => {
    const a = review('back');
    expect(legChanged(a, review('back', { read: read({ healthFactor: 1n, legs: [{ asset: A, amount: 100n, max: 5n, hold: null }, { asset: C, amount: 50n, max: 1n, hold: null }] }) }), copy)).toBeNull();
    expect(legChanged(a, review('back', { read: read({ legs: [{ asset: A, amount: 99n, max: 30n, hold: null }, { asset: C, amount: 50n, max: 0n, hold: null }] }) }), copy)).toBe('repay.changedLoan');
    expect(legChanged(a, review('back', { read: read({ holder: OTHER }) }), copy)).toBe('repay.changedHolders');
    expect(legChanged(review('wallet'), review('wallet', { allowance: 0n, approvalSteps: 1 }), copy)).toBe('repay.changedFunds');
  });
  it('calls the protocol for exactly the asset and amount chosen', () => {
    const names = { wallet: 'addBasketCollateral', vault: 'addBasketCollateralFromVault', back: 'withdrawBasketCollateral' };
    for (const a of ['wallet', 'vault', 'back'] as const) {
      const sent = decodeFunctionData({ abi: DIAMOND_ABI_VIEM as Abi, data: encodeFunctionData(legCall(9n, { action: a, asset: C, amount: 4n })) });
      expect(sent.functionName).toBe(names[a]);
      expect(sent.args?.map((x) => String(x).toLowerCase())).toEqual(['9', C, '4']);
    }
  });
});

describe('the outcome', () => {
  const added = (over: { loanId?: bigint; asset?: Hex; left?: bigint; hf?: bigint; fromVault?: boolean; address?: Hex } = {}): Log =>
    ({
      address: over.address ?? DIAMOND,
      topics: encodeEventTopics({ abi: DIAMOND_ABI_VIEM as Abi, eventName: 'BasketCollateralAdded', args: { loanId: over.loanId ?? 9n, borrower: ME, asset: over.asset ?? A } }),
      data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bool' }, { type: 'address' }], [0n, 10n, over.left ?? 110n, over.hf ?? 2n * 10n ** 18n, over.fromVault ?? true, ME]),
      logIndex: 0,
    }) as unknown as Log;
  it('is read for this loan and asset, from the Diamond only', () => {
    const c = { action: 'vault', asset: A } as const;
    expect(legMoved([added()], DIAMOND, 9n, c)).toEqual({ amount: 10n, left: 110n, healthFactor: 2n * 10n ** 18n, fromVault: true });
    for (const other of [added({ loanId: 8n }), added({ asset: C }), added({ address: OTHER })]) expect(legMoved([other], DIAMOND, 9n, c)).toBeNull();
  });
  it('states what the loan holds after, and an uncomputed health factor as unknown', () => {
    const of = (logs: Log[]) => measureLeg(review('vault'), logs, DIAMOND, ME, w, copy).map((l) => l.status);
    expect(of([added()])).toEqual(['done', 'done', 'done']);
    expect(of([added({ hf: 0n })])).toEqual(['done', 'unknown', 'done']);
    // More went into the loan than was read before: the step still ran.
    expect(of([added({ left: 111n })])[0]).toBe('done');
    expect(of([])).toEqual(['unknown']);
  });
});

describe('isBasketLoan', () => {
  it('is a loan of a token that names no single collateral, never a rental', () => {
    expect(isBasketLoan({ assetType: 0, collateralAsset: ZERO })).toBe(true);
    expect(isBasketLoan({ assetType: 0, collateralAsset: A })).toBe(false);
    expect(isBasketLoan({ assetType: 1, collateralAsset: ZERO })).toBe(false);
  });
});
