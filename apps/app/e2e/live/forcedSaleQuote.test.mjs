import { describe, expect, it } from 'vitest';
import { encodeFunctionResult, toFunctionSelector } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { CLOSE_OUT_ASK } from '@vaipakam/lib/closeOutPreview';
import { forcedSaleQuoteAmount } from '@vaipakam/lib/routeBuilder';
import { DEFAULT_SALE_ASK, quoteFromPlan, readDefaultQuote } from './forcedSaleQuote.mjs';

const plan = (sell, maxSell) => ({ debt: 0n, need: 0n, sell, floor: 0n, covered: true, maxSell });

describe('live-drive forced-sale quote (#2796)', () => {
  it('quotes exactly what the app quotes', () => {
    for (const [sell, maxSell] of [
      [1_000n, 1_020n],
      [1_000n, 1_021n],
      [5_000n, 5_000n],
      [1n, 2n],
      [10n ** 18n, 10n ** 18n + 2n * 10n ** 16n],
    ]) {
      expect(quoteFromPlan(plan(sell, maxSell))).toBe(forcedSaleQuoteAmount(plan(sell, maxSell)));
    }
  });

  it('quotes 0 where the app has no sale to quote', () => {
    expect(forcedSaleQuoteAmount(plan(0n, 0n))).toBeNull();
    expect(quoteFromPlan(plan(0n, 0n))).toBe(0n);
  });

  it('reads the plan as the default would size it, at the pinned block when given', async () => {
    expect(DEFAULT_SALE_ASK).toBe(CLOSE_OUT_ASK.DefaultSale);
    const view = DIAMOND_ABI_VIEM.find((e) => e.type === 'function' && e.name === 'previewForcedSale');
    const data = encodeFunctionResult({ abi: [view], functionName: 'previewForcedSale', result: { ...plan(100n, 102n), floorBps: 0n } });
    const calls = [];
    const pubOf = (answer) => ({ simulateContract: async (req) => (calls.push(req), { result: [answer] }) });
    const good = pubOf({ ok: true, view_: toFunctionSelector(view), data });
    expect(await readDefaultQuote(good, '0x1', DIAMOND_ABI_VIEM, 7n, 9n)).toBe(101n);
    expect(calls[0]).toMatchObject({ functionName: 'previewAsCloseOut', args: [[{ id: 7n, kind: 4 }]], blockNumber: 9n });
    await readDefaultQuote(good, '0x1', DIAMOND_ABI_VIEM, 7n);
    expect('blockNumber' in calls[1]).toBe(false);
    await expect(readDefaultQuote(pubOf({ ok: false, view_: '0x00000000', data: '0xdeadbeef' }), '0x1', DIAMOND_ABI_VIEM, 7n)).rejects.toThrow(/refused/);
    await expect(readDefaultQuote(pubOf({ ok: true, view_: '0x00000000', data }), '0x1', DIAMOND_ABI_VIEM, 7n)).rejects.toThrow(/another view/);
  });
});
