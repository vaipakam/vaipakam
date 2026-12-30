import { describe, expect, it } from 'vitest';
import { BaseError, encodeFunctionResult, toFunctionSelector, type Abi, type AbiFunction } from 'viem';
import { ForcedSalePreviewFacetABI, RiskFacetABI } from '@vaipakam/contracts/abis';
import { refusalFromError } from '../eligibility/refusal';
import { answerOrNull } from './answer';
import { ASKS_PER_CALL, askCloseOut, readHealthFactors, readLoanHealth } from './closeOut';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const RISK = RiskFacetABI as Abi;
const HF = toFunctionSelector(RISK.find((e) => e.type === 'function' && e.name === 'calculateHealthFactor') as AbiFunction);
const figure = (v: bigint) => encodeFunctionResult({ abi: RISK, functionName: 'calculateHealthFactor', result: v } as never);

/** A source that answers each loan with its own id as the figure, refuses
 *  the loans in `refused` and fails a call that asks about one in `broken`. */
function source(refused: readonly bigint[] = [], broken: readonly bigint[] = []) {
  const calls: { ids: bigint[]; block: bigint | undefined }[] = [];
  const client = {
    simulateContract: async (q: { args: [readonly { id: bigint; kind: number }[]]; blockNumber?: bigint }) => {
      const ids = q.args[0].map((a) => a.id);
      calls.push({ ids, block: q.blockNumber });
      if (ids.some((id) => broken.includes(id))) throw new Error('timeout');
      return { result: ids.map((id) => (refused.includes(id) ? { ok: false, view_: HF, data: '0x' } : { ok: true, view_: HF, data: figure(id) })) };
    },
  } as never;
  return { client, calls };
}

describe('the close-out reads', () => {
  it('gives the figure at the block asked for', async () => {
    const s = source();
    expect(await askCloseOut(s.client, DIAMOND, 'HealthFactor', 7n, 9n)).toEqual({ view: 'calculateHealthFactor', value: 7n });
    expect(s.calls).toEqual([{ ids: [7n], block: 9n }]);
  });
  it('turns a refused question into its revert: an unknown, never a zero', async () => {
    const p = askCloseOut(source([7n]).client, DIAMOND, 'HealthFactor', 7n);
    await expect(p).rejects.toBeInstanceOf(BaseError);
    expect(await answerOrNull(p)).toBeNull();
    expect(refusalFromError(await p.catch((e: unknown) => e)).reason).not.toBe('');
  });
  it('leaves a failed source to the rail', async () => {
    await expect(answerOrNull(askCloseOut(source([], [7n]).client, DIAMOND, 'HealthFactor', 7n))).rejects.toThrow('timeout');
  });
  it('reads a loan’s figures in one call, a refused one unread beside the rest', async () => {
    const ltv = toFunctionSelector(RISK.find((e) => e.type === 'function' && e.name === 'calculateLTV') as AbiFunction);
    const basis = toFunctionSelector((ForcedSalePreviewFacetABI as Abi).find((e) => e.type === 'function' && e.name === 'closeOutPriceBasis') as AbiFunction);
    const one = encodeFunctionResult({ abi: ForcedSalePreviewFacetABI as Abi, functionName: 'closeOutPriceBasis', result: [true, 99n] } as never);
    let asked: unknown;
    const client = {
      simulateContract: async (q: { args: unknown[] }) => {
        asked = q.args[0];
        return { result: [{ ok: true, view_: HF, data: figure(5n) }, { ok: false, view_: ltv, data: '0x' }, { ok: true, view_: basis, data: one }] };
      },
    } as never;
    expect(await readLoanHealth(client, DIAMOND, 7n, 9n)).toEqual({ healthFactor: 5n, ltvBps: null, priceBasis: { oneSource: true, closesAt: 99n } });
    expect(asked).toEqual([{ id: 7n, kind: 0 }, { id: 7n, kind: 1 }, { id: 7n, kind: 6 }]);
    await expect(readLoanHealth(source([], [7n]).client, DIAMOND, 7n, 9n)).rejects.toThrow('timeout');
  });
  it('asks a list in parts, in order, and leaves only what was refused or failed unread', async () => {
    const ids = Array.from({ length: ASKS_PER_CALL * 2 + 1 }, (_, i) => BigInt(i + 1));
    const s = source([3n], [BigInt(ASKS_PER_CALL + 1)]);
    const got = await readHealthFactors(s.client, DIAMOND, ids);
    expect(s.calls.map((c) => c.ids.length)).toEqual([ASKS_PER_CALL, ASKS_PER_CALL, 1]);
    expect(got).toEqual(ids.map((id, i) => (id === 3n || (i >= ASKS_PER_CALL && i < 2 * ASKS_PER_CALL) ? null : id)));
    expect(await readHealthFactors(s.client, DIAMOND, [])).toEqual([]);
  });
});
