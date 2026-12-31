import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type AbiEvent, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import type { BasketTopUpRead } from '@vaipakam/lib/basketTopUpRead';
import { boundsText, measureTopUp, runNowText, sameBorrowingNow, topUpReceipt, type TopUpChoice, type TopUpReview } from './review';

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

describe('basket top-up: the borrowing a step acts on', () => {
  const on = (borrowingId: bigint, choice: TopUpChoice = { action: 'fund', amount: 5n }) => ({ choice, loanId: 42n, read: { facts: { borrowingId } } as BasketTopUpRead });
  const chain = (answer: bigint | Error) => ({ readContract: async () => { if (answer instanceof Error) throw answer; return answer; } }) as never;

  it('is the one the review names', async () => {
    expect(await sameBorrowingNow(chain(7n), LEG, on(7n))).toBe(true);
    expect(await sameBorrowingNow(chain(0n), LEG, on(0n))).toBe(true);
  });

  it('is not the reviewed one once the loan counts elsewhere, in one opened since, or in none', async () => {
    expect(await sameBorrowingNow(chain(8n), LEG, on(7n))).toBe(false);
    expect(await sameBorrowingNow(chain(8n), LEG, on(0n))).toBe(false);
    expect(await sameBorrowingNow(chain(0n), LEG, on(7n))).toBe(false);
  });

  it('is not asked for a step that names the borrowing itself', async () => {
    for (const action of ['clear', 'withdraw'] as const) expect(await sameBorrowingNow(chain(new Error('down')), LEG, on(7n, { action }))).toBe(true);
  });

  it('is never assumed when the chain cannot be read', async () => {
    await expect(sameBorrowingNow(chain(new Error('down')), LEG, on(7n))).rejects.toThrow('down');
  });
});

describe('basket top-up: the levels a step states', () => {
  const trigger = 1_209_000_000_000_000_000n;
  const target = 1_359_000_000_000_000_001n;
  const words = { amount: (_a: Hex, v: bigint, exact: boolean) => `${v}${exact ? ' exact' : ''}`, symbol: () => 'LEG' };
  const review = (choice: TopUpChoice) =>
    ({
      loanId: 7n,
      choice,
      read: read({ facts: { borrowingId: 1n, reserveLeg: LEG, reserved: 0n, triggerHf: trigger, targetHf: target } } as unknown as Partial<BasketTopUpRead>),
      approvalSteps: 1,
      readAt: 1,
    }) as unknown as TopUpReview;
  const values = (choice: TopUpChoice) => topUpReceipt(review(choice), words, copy).rows.map((r) => (r.value.kind === 'text' ? String(r.value.text) : ''));

  it('are every digit the wallet signs, and every digit set before', () => {
    const arm: TopUpChoice = { action: 'arm', trigger, target };
    expect(values(arm)).toEqual(expect.arrayContaining(['1.209', '1.359000000000000001']));
    expect(topUpReceipt(review(arm), words, copy).consequences.join()).toContain('"trigger":"1.209","target":"1.359000000000000001"');
    expect(values({ action: 'clear' }).join()).toContain('"trigger":"1.209","target":"1.359000000000000001"');
  });

  it('are named exactly in a bound they cross, and the approval names the exact amount', () => {
    const b = { triggerMinHf: trigger, triggerMaxHf: target, minMarginHf: 5n * 10n ** 15n, targetMaxHf: 2n * 10n ** 18n } as never;
    expect(boundsText('triggerLow', b, copy)).toContain('"min":"1.209","max":"1.359000000000000001","margin":"0.005","targetMax":"2"');
    expect(values({ action: 'fund', amount: 5n }).join()).toContain('"amount":"5 exact"');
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
