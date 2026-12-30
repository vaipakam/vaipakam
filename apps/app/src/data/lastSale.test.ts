/** #3640: the last sale and the repayment window, as the contract states them. */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';

const m = vi.hoisted(() => ({ grace: vi.fn() }));
vi.mock('../contracts/preflights', async (orig) => ({
  ...(await orig<object>()),
  readLoanGraceSecondsLive: m.grace,
  isFunctionDoesNotExistRevert: (e: unknown) => e instanceof Error && e.message === 'no route',
}));

import { LAST_SALE_PHASES, lastSalePhaseOf, priceSteps, readLastSale, sameLot, type LastSale } from './lastSale';
import { readRepaymentWindow, repaymentTakenNow, takesPart, takesWhole, WINDOWS } from './repaymentWindow';

const DIAMOND = '0x00000000000000000000000000000000000000d1';
const A = '0x00000000000000000000000000000000000000aa';
const B = '0x00000000000000000000000000000000000000bb';
const raw = {
  phase: 3, silentAsset: A, confirmedAt: 10n, countedFor: 100n, waitFor: 100, saleFor: 300, endsAt: 1_300n,
  lotAssets: [A, B], lots: [5n, 6n], payAsset: B, owed: 100n, slowFrom: 80n, priceNow: 400n, refusal: '0x',
};
type Answer = unknown | Error;
const client = (window: Answer, sale: Answer = raw) =>
  ({
    getBlock: async () => ({ number: 9n, timestamp: 1_050n }),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
      const a = functionName === 'repaymentWindow' ? window : sale;
      if (a instanceof Error) throw a;
      return a;
    }),
  }) as unknown as PublicClient & { readContract: ReturnType<typeof vi.fn> };

describe('the repayment window', () => {
  it('names each answer, and which of them take a repayment', async () => {
    const names = await Promise.all([0, 1, 2, 3, 4, 5].map((w) => readRepaymentWindow(client(w), DIAMOND, 7)));
    expect(names).toEqual(['none', 'before-grace-end', 'waits-for-price', 'full-only', 'fallback', 'closed']);
    expect(names.map((w) => takesWhole(w!))).toEqual([false, true, true, true, true, false]);
    expect(names.map((w) => takesPart(w!))).toEqual([false, true, true, false, false, false]);
  });

  it.each([
    ['RepaymentWindow', WINDOWS],
    ['LastSalePhase', LAST_SALE_PHASES],
  ])('names %s as the contract lists it', (name, ours) => {
    const src = readFileSync(new URL('../../../../contracts/src/interfaces/ILastSale.sol', import.meta.url), 'utf8');
    const theirs = new RegExp(`enum ${name} \\{([^}]*)\\}`).exec(src)![1].split(',').map((n) => n.trim());
    expect(ours).toEqual(theirs.map((n) => n.replace(/(?<=[a-z])(?=[A-Z])/g, '-').toLowerCase()));
  });

  it('is null only without the read; a failed read and an unknown answer throw', async () => {
    expect(await readRepaymentWindow(client(new Error('no route')), DIAMOND, 7)).toBeNull();
    await expect(readRepaymentWindow(client(new Error('timeout')), DIAMOND, 7)).rejects.toThrow('timeout');
    await expect(readRepaymentWindow(client(6), DIAMOND, 7)).rejects.toThrow();
  });

  it('compares dates only where the contract has no answer', async () => {
    m.grace.mockResolvedValue(50n);
    const live = { startTime: 1_000n - 86_400n, durationDays: 1n, pauseLog: [], outageWindow: { downAt: 0n, windowEnd: 0n }, readAtTimestamp: 1_000n } as never;
    const at = (c: PublicClient, chainNow: bigint) => repaymentTakenNow({ client: c, diamond: DIAMOND, loanId: 7, live, chainNow });
    expect(await at(client(2), 99_999n)).toEqual({ whole: true, part: true });
    expect(await at(client(3), 99_999n)).toEqual({ whole: true, part: false });
    expect(await at(client(4), 99_999n)).toEqual({ whole: true, part: false });
    expect(await at(client(5), 1n)).toEqual({ whole: false, part: false });
    expect(m.grace).not.toHaveBeenCalled();
    expect(await at(client(new Error('no route')), 1_050n)).toEqual({ whole: true, part: true });
    expect(await at(client(new Error('no route')), 1_051n)).toEqual({ whole: false, part: false });
  });
});

describe('readLastSale', () => {
  it('reads both answers at one block', async () => {
    const c = client(2);
    const s = await readLastSale(c, DIAMOND, 7);
    expect(s).toMatchObject({
      kind: 'ready',
      window: 'waits-for-price',
      now: 1_050n,
      sale: { phase: 'on-sale', lot: [{ asset: A, amount: 5n }, { asset: B, amount: 6n }], priceNow: 400n, refusal: null },
    });
    for (const [call] of c.readContract.mock.calls) expect(call).toMatchObject({ blockNumber: 9n, args: [7n] });
  });

  it('keeps a refusal, and never reads a failure as no sale', async () => {
    expect(await readLastSale(client(2, { ...raw, refusal: '0x12345678' }), DIAMOND, 7)).toMatchObject({ sale: { refusal: '0x12345678' } });
    expect(await readLastSale(client(new Error('no route')), DIAMOND, 7)).toEqual({ kind: 'unsupported' });
    expect(await readLastSale(client(2, new Error('no route')), DIAMOND, 7)).toEqual({ kind: 'unsupported' });
    expect(await readLastSale(client(2, new Error('timeout')), DIAMOND, 7)).toEqual({ kind: 'unknown' });
    expect(await readLastSale(client(2, { ...raw, phase: 7 }), DIAMOND, 7)).toEqual({ kind: 'unknown' });
    expect(await readLastSale(client(2, { ...raw, lots: [5n] }), DIAMOND, 7)).toEqual({ kind: 'unknown' });
    expect(lastSalePhaseOf('3')).toBeUndefined();
  });
});

describe('priceSteps', () => {
  const sale = { phase: 'on-sale', saleFor: 300n, endsAt: 1_300n, slowFrom: 80n, owed: 100n } as LastSale;
  it('states the steps still ahead, never under what is owed', () => {
    expect(priceSteps(sale, 1_000n)).toEqual([
      { at: 1_100n, price: 320n },
      { at: 1_200n, price: 160n },
      { at: 1_300n, price: 100n },
    ]);
    expect(priceSteps(sale, 1_100n).map((s) => s.at)).toEqual([1_200n, 1_300n]);
    expect(priceSteps({ ...sale, owed: 200n }, 1_100n).map((s) => s.price)).toEqual([200n, 200n]);
    expect(priceSteps({ ...sale, phase: 'open' }, 1_000n)).toEqual([]);
  });
});

describe('sameLot', () => {
  const s = { payAsset: B, lot: [{ asset: A, amount: 5n }], priceNow: 9n } as unknown as LastSale;
  it('holds for the same assets and amounts at any price', () => {
    expect(sameLot(s, { ...s, priceNow: 1n })).toBe(true);
    expect(sameLot(s, { ...s, lot: [{ asset: A, amount: 4n }] })).toBe(false);
    expect(sameLot(s, { ...s, lot: [{ asset: B, amount: 5n }] })).toBe(false);
    expect(sameLot(s, { ...s, lot: [] })).toBe(false);
    expect(sameLot(s, { ...s, payAsset: A })).toBe(false);
  });
});
