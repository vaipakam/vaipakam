import { describe, expect, it } from 'vitest';
import type { BasketTopUpRead } from '@vaipakam/lib/basketTopUpRead';
import { runNowText, sameBorrowingNow, type TopUpChoice } from './review';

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
