/**
 * #4537 part D1: the basket check every single-collateral pass asks before it
 * acts. Fails closed: a basket is skipped, and an ERC-20 loan whose kind
 * cannot be settled is skipped as unread, never treated as single collateral.
 */
import { describe, expect, it, vi } from 'vitest';
import { ContractFunctionRevertedError, type Abi, type PublicClient } from 'viem';
import { BasketFacetABI } from '@vaipakam/contracts/abis';
import {
  basketSkipReason,
  basketVerdict,
  classifyCollateral,
  needsKindRead,
  readCollateralKind,
  type CollateralKindRead,
} from '../src/basketGuard';
import { BASKET_ALERT_INTERVAL_SEC, HELD_ALERT_INTERVAL_SEC, LoanSkips, loanSkipCounts } from '../src/loanSkips';
import { heldWithoutRoute } from '../src/failedSale';
import type { Env } from '../src/env';

const ZERO = '0x0000000000000000000000000000000000000000';
const WETH = '0x00000000000000000000000000000000000000aa';
const LEG_A = '0x00000000000000000000000000000000000000a1';
const LEG_B = '0x00000000000000000000000000000000000000a2';
const DIAMOND = '0x00000000000000000000000000000000000000d1';

const single: CollateralKindRead = { kind: 'read', collateralKind: 0, legs: [WETH] };
const basket: CollateralKindRead = { kind: 'read', collateralKind: 1, legs: [LEG_A, LEG_B] };

describe('classifyCollateral', () => {
  it('needs the kind read only for an ERC-20 collateral', () => {
    expect(needsKindRead({ collateralAsset: WETH, collateralAssetType: 0 })).toBe(true);
    expect(needsKindRead({ collateralAsset: WETH, collateralAssetType: 1 })).toBe(false);
    expect(needsKindRead({ collateralAsset: WETH, collateralAssetType: 2n })).toBe(false);
  });

  const cases: Array<[string, { collateralAsset: string; collateralAssetType: number }, CollateralKindRead | null, string]> = [
    ['NFT with an asset named', { collateralAsset: WETH, collateralAssetType: 1 }, null, 'single'],
    ['NFT with no asset named', { collateralAsset: ZERO, collateralAssetType: 1 }, null, 'unread'],
    ['ERC-20 read single, asset named', { collateralAsset: WETH, collateralAssetType: 0 }, single, 'single'],
    ['ERC-20 read single, no asset named', { collateralAsset: ZERO, collateralAssetType: 0 }, single, 'unread'],
    ['ERC-20 read basket, no asset named', { collateralAsset: ZERO, collateralAssetType: 0 }, basket, 'basket'],
    ['ERC-20 read basket, asset named', { collateralAsset: WETH, collateralAssetType: 0 }, basket, 'unread'],
    ['ERC-20 unrouted, asset named', { collateralAsset: WETH, collateralAssetType: 0 }, { kind: 'unrouted' }, 'single'],
    ['ERC-20 unrouted, no asset named', { collateralAsset: ZERO, collateralAssetType: 0 }, { kind: 'unrouted' }, 'unread'],
    ['ERC-20 read failed', { collateralAsset: WETH, collateralAssetType: 0 }, { kind: 'failed', error: 'rpc down' }, 'unread'],
    ['ERC-20 not read', { collateralAsset: WETH, collateralAssetType: 0 }, null, 'unread'],
    ['ERC-20 unknown kind', { collateralAsset: WETH, collateralAssetType: 0 }, { kind: 'read', collateralKind: 7, legs: [] }, 'unread'],
  ];
  for (const [name, fields, read, want] of cases) {
    it(name, () => expect(classifyCollateral(fields, read).kind).toBe(want));
  }

  it('keeps the basket legs', () => {
    const cls = classifyCollateral({ collateralAsset: ZERO, collateralAssetType: 0 }, basket);
    expect(cls).toEqual({ kind: 'basket', legs: [LEG_A, LEG_B] });
  });
});

describe('basketSkipReason', () => {
  it('gives no reason for single collateral', () => {
    expect(basketSkipReason({ kind: 'single' }, 'x')).toBeNull();
  });
  it('names the step and the leg count for a basket', () => {
    expect(basketSkipReason({ kind: 'basket', legs: [LEG_A, LEG_B] }, 'periodic interest sale')).toBe(
      'basket-no-route (periodic interest sale: a basket loan of 2 legs; basket servicing is switched off on this keeper)',
    );
  });
  it('says a basket known only by a refusal is one, with no leg count to give', () => {
    expect(basketSkipReason({ kind: 'basket', legs: null }, 'exit instruction run')).toMatch(/^basket-no-route \(exit instruction run: a basket loan;/);
  });
  it('says an unread loan is not treated as single collateral', () => {
    expect(basketSkipReason({ kind: 'unread', why: 'rpc down' }, 'past-grace default')).toMatch(
      /^basket-check-unread \(past-grace default: rpc down; not treated as single collateral\)$/,
    );
  });
});

function client(readContract: (args: { functionName: string }) => unknown): PublicClient {
  return { readContract: vi.fn(async (args: { functionName: string }) => readContract(args)) } as unknown as PublicClient;
}

describe('readCollateralKind', () => {
  it('reads the kind and the leg assets', async () => {
    const c = client(() => [1, [{ asset: LEG_A, amount: 1n }, { asset: LEG_B, amount: 2n }]]);
    expect(await readCollateralKind(c, DIAMOND, 5n)).toEqual({ kind: 'read', collateralKind: 1, legs: [LEG_A, LEG_B] });
  });
  it('reads an unrouted view as a Diamond that predates baskets', async () => {
    const c = client(() => {
      throw new ContractFunctionRevertedError({ abi: BasketFacetABI as Abi, data: '0xa9ad62f8', functionName: 'getLoanCollateral' });
    });
    expect(await readCollateralKind(c, DIAMOND, 5n)).toEqual({ kind: 'unrouted' });
  });
  it('reads any other failure as failed, never throws', async () => {
    const c = client(() => {
      throw new Error('rpc down');
    });
    const r = await readCollateralKind(c, DIAMOND, 5n);
    expect(r.kind).toBe('failed');
  });
});

describe('basketVerdict', () => {
  it('skips a basket loan', async () => {
    const c = client(() => [1, [{ asset: LEG_A }, { asset: LEG_B }]]);
    const v = await basketVerdict(c, DIAMOND, 5n, { collateralAsset: ZERO, collateralAssetType: 0 }, 'step');
    expect(v).toMatch(/^basket-no-route/);
  });
  it('lets single collateral through', async () => {
    const c = client(() => [0, [{ asset: WETH }]]);
    expect(await basketVerdict(c, DIAMOND, 5n, { collateralAsset: WETH, collateralAssetType: 0 }, 'step')).toBeNull();
  });
  it('makes no read for an NFT collateral', async () => {
    const c = client(() => {
      throw new Error('should not read');
    });
    expect(await basketVerdict(c, DIAMOND, 5n, { collateralAsset: WETH, collateralAssetType: 1 }, 'step')).toBeNull();
    expect(c.readContract).not.toHaveBeenCalled();
  });
  it('skips as unread when the read fails', async () => {
    const c = client(() => {
      throw new Error('rpc down');
    });
    const v = await basketVerdict(c, DIAMOND, 5n, { collateralAsset: WETH, collateralAssetType: 0 }, 'step');
    expect(v).toMatch(/^basket-check-unread/);
  });
});


describe('LoanSkips', () => {
  const env = {} as Env;

  it('ignores an ordinary skip reason and sends nothing', async () => {
    const skips = new LoanSkips('periodicSettle', 84532);
    expect(skips.note(1n, 'not-due')).toBe(false);
    const send = vi.fn();
    expect(await skips.flush(env, Date.now() + 1000, send)).toBe('suppressed');
    expect(send).not.toHaveBeenCalled();
  });

  it('counts each skip and sends them once, as one digest bounded by the deadline', async () => {
    const skips = new LoanSkips('graceDefault', 84532);
    const before = loanSkipCounts().get('graceDefault:basket') ?? 0;
    expect(skips.note(9n, 'basket-no-route (x)')).toBe(true);
    expect(skips.note(10n, 'basket-check-unread (y)')).toBe(true);
    // A loan noted twice in one run is one entry.
    skips.note(9n, 'basket-no-route (x)');
    expect(skips.size).toBe(2);
    expect(loanSkipCounts().get('graceDefault:basket')).toBe(before + 2);
    const send = vi.fn(async () => 'sent' as const);
    const deadline = Date.now() + 5000;
    expect(await skips.flush(env, deadline, send)).toBe('sent');
    expect(send).toHaveBeenCalledTimes(1);
    const call = send.mock.calls[0] as unknown as [Env, (n: number) => string, { key: string; group: string }[], string, number, undefined, number, number];
    expect(call[1](2)).toContain('2 basket loans not acted on');
    expect(call[2].map((e) => [e.key, e.group])).toEqual([
      ['basket-skip:84532:graceDefault:9:basket', 'basket'],
      ['basket-skip:84532:graceDefault:10:unread', 'unread'],
    ]);
    expect(call[4]).toBe(BASKET_ALERT_INTERVAL_SEC);
    expect(call[6]).toBe(84532);
    expect(call[7]).toBe(deadline);
  });

  it('tells of a held sale by its venue, and again each day it lasts (#4960)', async () => {
    const skips = new LoanSkips('liquidator', 1);
    const { reason, held } = heldWithoutRoute('health-factor liquidation', 'no venue quoted', [{ failed: ['zeroex:unanswered'], ranked: [] }]);
    expect(skips.note(4n, reason, held)).toBe(true);
    skips.note(5n, 'basket-check-unread (y)');
    const send = vi.fn(async () => 'sent' as const);
    expect(await skips.flush(env, Date.now() + 1000, send)).toBe('sent');
    const calls = send.mock.calls as unknown as [Env, (n: number) => string, { key: string }[], string, number][];
    expect(calls.map((c) => [c[1](1), c[2].map((e) => e.key), c[4]])).toEqual([
      ['Keeper liquidator chain=1: 1 basket loan not acted on:', ['basket-skip:1:liquidator:5:unread'], BASKET_ALERT_INTERVAL_SEC],
      ['URGENT keeper chain=1: forced sales held, 1 trading venue not heard from:', ['held-venue:1:zeroex:started'], HELD_ALERT_INTERVAL_SEC],
    ]);
  });

  it('never throws when the alert does', async () => {
    const skips = new LoanSkips('liquidator', 1);
    skips.note(3n, 'basket-no-route (x)');
    const send = vi.fn(async () => {
      throw new Error('boom');
    });
    expect(await skips.flush(env, Date.now() + 1000, send)).toBe('failed');
  });
});
