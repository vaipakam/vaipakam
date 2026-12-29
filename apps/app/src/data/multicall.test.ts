/**
 * #126 — the shared multicall encoding: every item is best-effort, and a
 * long list splits at the facet's cap with order kept.
 */
import { describe, expect, it } from 'vitest';
import { decodeFunctionData } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { chunkForMulticall, encodeBestEffort, MAX_MULTICALL_CALLS, STEPS_PER_BATCH } from './multicall';

describe('encodeBestEffort', () => {
  it('encodes each call with allowFailure set', () => {
    const calls = encodeBestEffort([
      { functionName: 'repayLoan', args: [7n] },
      { functionName: 'precloseDirect', args: [9n] },
    ]);
    expect(calls.every((c) => c.allowFailure)).toBe(true);
    const decoded = calls.map((c) => decodeFunctionData({ abi: DIAMOND_ABI_VIEM, data: c.callData }));
    expect(decoded.map((d) => [d.functionName, d.args])).toEqual([
      ['repayLoan', [7n]],
      ['precloseDirect', [9n]],
    ]);
  });
});

describe('chunkForMulticall', () => {
  it('leaves room for the settings version and keeps order', () => {
    const items = Array.from({ length: STEPS_PER_BATCH * 2 + 1 }, (_, i) => i);
    const chunks = chunkForMulticall(items);
    expect(chunks.map((c) => c.length)).toEqual([STEPS_PER_BATCH, STEPS_PER_BATCH, 1]);
    expect(STEPS_PER_BATCH + 1).toBe(MAX_MULTICALL_CALLS);
    expect(chunks.flat()).toEqual(items);
  });

  it('returns nothing for nothing', () => {
    expect(chunkForMulticall([])).toEqual([]);
  });
});
