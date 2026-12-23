/**
 * The gas rule for a best-effort batch (#126, #4540): sized from the form in
 * which an item that runs out of gas reverts the whole call.
 */
import { describe, expect, it } from 'vitest';
import { gasLimitFromEstimate } from './gasLimit';
import { bestEffortGasEstimate, bestEffortGasLimit, type EncodedMulticallCall } from './bestEffortGas';

/** `n` best-effort items, each with its own calldata. */
const batch = (n: number): EncodedMulticallCall[] =>
  Array.from({ length: n }, (_, i) => ({ callData: `0x0${i + 1}` as const, allowFailure: true }));

describe('bestEffortGasLimit', () => {
  const calls = batch(3);
  const ok = { success: true, returnData: '0x' as const };
  const skip = { success: false, returnData: '0x' as const };

  it('sizes from the strict form of the same batch, plus the margin', async () => {
    const seen: boolean[][] = [];
    const limit = await bestEffortGasLimit(calls, {
      estimate: async (c) => {
        seen.push(c.map((i) => i.allowFailure));
        return 1_000_000n;
      },
      simulate: async () => {
        throw new Error('not reached');
      },
    });
    expect(seen).toEqual([[false, false, false]]);
    expect(limit).toBe(gasLimitFromEstimate(1_000_000n));
    // The batch itself is untouched: still sent best-effort.
    expect(calls.every((c) => c.allowFailure)).toBe(true);
  });

  it('when an item would revert, re-estimates the whole batch with only the items that ran required', async () => {
    const seen: { data: string; allowFailure: boolean }[][] = [];
    const limit = await bestEffortGasLimit(calls, {
      estimate: async (c) => {
        seen.push(c.map((i) => ({ data: i.callData, allowFailure: i.allowFailure })));
        if (c.every((i) => !i.allowFailure)) throw new Error('reverts');
        return 900_000n;
      },
      simulate: async () => [ok, skip, ok],
    });
    // Every item stays, in order: the failing one still runs and spends
    // gas, and a later item may depend on an earlier one.
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual([
      { data: calls[0].callData, allowFailure: false },
      { data: calls[1].callData, allowFailure: true },
      { data: calls[2].callData, allowFailure: false },
    ]);
    expect(limit).toBe(gasLimitFromEstimate(900_000n));
  });

  it('leaves it to the wallet when no item would run', async () => {
    const limit = await bestEffortGasLimit(calls, {
      estimate: async () => {
        throw new Error('reverts');
      },
      simulate: async () => [skip, skip, skip],
    });
    expect(limit).toBeUndefined();
  });

  it('leaves it to the wallet when the marked batch reverts too', async () => {
    const limit = await bestEffortGasLimit(calls, {
      estimate: async () => {
        throw new Error('reverts');
      },
      simulate: async () => [ok, skip, ok],
    });
    expect(limit).toBeUndefined();
  });
});

describe('bestEffortGasEstimate (#4321)', () => {
  const calls = batch(2);
  it('is the strict-form estimate before the margin, never the best-effort form', async () => {
    const seen: boolean[][] = [];
    const estimate = await bestEffortGasEstimate(calls, {
      estimate: async (c) => {
        seen.push(c.map((i) => i.allowFailure));
        return 900_000n;
      },
      simulate: async () => {
        throw new Error('not reached');
      },
    });
    expect(seen).toEqual([[false, false]]);
    expect(estimate).toBe(900_000n);
  });
});
