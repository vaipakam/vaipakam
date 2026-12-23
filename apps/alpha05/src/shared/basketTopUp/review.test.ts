import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type AbiEvent, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import type { BasketTopUpRead } from '@vaipakam/lib/basketTopUpRead';
import { measureTopUp, runNowText, type TopUpReview } from './review';

type Hex = `0x${string}`;
const LEG = '0x0000000000000000000000000000000000000003' as Hex;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const w = { amount: (_a: Hex, v: bigint) => `${v}` };
const read = (over: Partial<BasketTopUpRead>): BasketTopUpRead => ({ topUpNow: null, topUpSkipNow: null, block: 1n, ...over }) as BasketTopUpRead;

describe('basket top-up: what a run now would do', () => {
  it('states the amount the plan would move', () => {
    expect(runNowText(read({ topUpNow: { healthFactor: 10n ** 18n, amount: 5n } }), LEG, w, copy)).toContain('basketTopUp.runNow{');
  });

  it('states the plan’s own skip reason when it names one, never the generic sentence', () => {
    const t = runNowText(read({ topUpSkipNow: { reason: 5, missing: 0n } }), LEG, w, copy);
    expect(t).toContain('basketTopUp.runNowSkipped');
    expect(t).toContain('runYourself.skipPriceUnavailable');
  });

  it('states a reason the page does not name as its code', () => {
    expect(runNowText(read({ topUpSkipNow: { reason: 99, missing: 0n } }), null, w, copy)).toContain('runYourself.skipOther');
  });

  it('uses the generic sentence only when the plan names no skip', () => {
    expect(runNowText(read({}), LEG, w, copy)).toBe('basketTopUp.runNowNone');
    expect(runNowText(read({}), null, w, copy)).toBeNull();
    expect(runNowText(null, LEG, w, copy)).toBeNull();
  });
});

describe('measureTopUp', () => {
  const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
  const ME = '0x0000000000000000000000000000000000000a11' as Hex;
  const words = { ...w, symbol: () => 'LEG' } as never;
  const funded = (borrowingId: bigint, amount: bigint): Log => {
    const args = { borrowingId, holder: ME, kind: 1, asset: LEG, amount, reserved: amount };
    const def = (DIAMOND_ABI_VIEM as readonly AbiEvent[]).find((e) => e.type === 'event' && e.name === 'BorrowingReserveFunded')!;
    const open = def.inputs.filter((i) => !i.indexed);
    return {
      address: DIAMOND,
      topics: encodeEventTopics({ abi: [def], eventName: def.name, args } as never),
      data: encodeAbiParameters(open, open.map((i) => args[i.name as keyof typeof args])),
    } as unknown as Log;
  };
  const review = { loanId: 42n, choice: { action: 'fund', amount: 5n }, read: { facts: { borrowingId: 7n, reserveLeg: LEG } } } as unknown as TopUpReview;

  it('states this borrowing’s own amounts when the transaction also funded another', () => {
    const [leg] = measureTopUp(review, [funded(6n, 900n), funded(7n, 5n)], DIAMOND, ME, words, copy);
    expect(leg).toEqual({ status: 'done', label: 'basketTopUp.fundDone{"amount":"5","reserved":"5"}' });
  });

  it('is unknown, not refused, when the receipt states nothing for this borrowing', () => {
    expect(measureTopUp(review, [funded(6n, 5n)], DIAMOND, ME, words, copy)[0]).toMatchObject({ status: 'unknown' });
  });
});
