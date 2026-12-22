import { describe, expect, it } from 'vitest';
import type { BasketTopUpRead } from '@vaipakam/lib/basketTopUpRead';
import { runNowText } from './review';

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
