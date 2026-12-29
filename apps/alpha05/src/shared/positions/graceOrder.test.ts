import { GraceSaleFacetABI } from '@vaipakam/contracts/abis';
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { BaseError, ContractFunctionRevertedError, toFunctionSelector, type Abi, type AbiFunction } from 'viem';
import { describe, expect, it } from 'vitest';
import { ORDER_STEP, ORDER_STOPS_ABI, readBorrowerRoute, readOrderAnswers, readOrderGivesWay } from './positionNft';

const D = Object.values(DEPLOYMENTS)[0]!.diamond;
const ME = `0x${'11'.repeat(20)}` as const;
const chain = (answers: Record<string, unknown>) => ({
  readContract: async (q: { functionName: string; args: readonly unknown[] }) => {
    if (!(q.functionName in answers)) throw new BaseError('refused', { cause: new ContractFunctionRevertedError({ abi: [], functionName: q.functionName }) });
    const a = answers[q.functionName];
    return typeof a === 'function' ? (a as (args: readonly unknown[]) => unknown)(q.args) : a;
  },
});
const ask = { loanId: 7n, step: ORDER_STEP.RepaidInFull, by: ME };

describe('a pending order and the step that arrives', () => {
  it('asks the protocol in the shape it exports', () => {
    const exported = (GraceSaleFacetABI as Abi).find((x): x is AbiFunction => x.type === 'function' && x.name === 'orderStopsStep')!;
    expect(toFunctionSelector(ORDER_STOPS_ABI[0])).toBe(toFunctionSelector(exported));
  });
  it('takes the protocol’s answer, and unread is never taken for either', async () => {
    expect(await readOrderGivesWay(chain({ orderStopsStep: false }), D, ask)).toBe(true);
    expect(await readOrderGivesWay(chain({ orderStopsStep: true }), D, ask)).toBe(false);
    expect(await readOrderGivesWay(chain({}), D, ask)).toBeNull();
  });
  it('asks each step on its own', async () => {
    const stops = (args: readonly unknown[]) => args[1] !== ORDER_STEP.RepaidInFull;
    expect(await readOrderAnswers(chain({ orderStopsStep: stops }), D, 7n, ME)).toEqual({ full: true, part: false, back: false });
  });
  it('is asked for only while an order is pending', async () => {
    expect(await readBorrowerRoute(chain({ positionRoute: 0 }), D, 2n, ask)).toEqual({ lock: 0, swapOrderDead: null, orderGivesWay: null });
    const pending = chain({ positionRoute: 4, isPositionRouteDead: false, orderStopsStep: false });
    expect(await readBorrowerRoute(pending, D, 2n, ask)).toEqual({ lock: 4, swapOrderDead: false, orderGivesWay: true });
  });
});
