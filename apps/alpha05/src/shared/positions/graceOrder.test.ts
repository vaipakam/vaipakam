import { GraceSaleQuoteFacetABI } from '@vaipakam/contracts/abis';
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { BaseError, ContractFunctionRevertedError, encodeFunctionData, toFunctionSelector, type Abi, type AbiFunction } from 'viem';
import { describe, expect, it } from 'vitest';
import { GRACE_SALE_ABI, readBorrowerRoute, readOrderByAnyone } from './positionNft';

const D = Object.values(DEPLOYMENTS)[0]!.diamond;
const chain = (answers: Record<string, unknown>) => ({
  readContract: async (q: { functionName: string }) => {
    if (!(q.functionName in answers)) throw new BaseError('refused', { cause: new ContractFunctionRevertedError({ abi: [], functionName: q.functionName }) });
    return answers[q.functionName];
  },
});

describe('the order anyone may post in the grace period', () => {
  it('is read in the shape the protocol exports', () => {
    const exported = (GraceSaleQuoteFacetABI as Abi).find((x): x is AbiFunction => x.type === 'function' && x.name === 'getGraceSale')!;
    const fields = (f: AbiFunction) => (f.outputs[0] as unknown as { components: { name: string; type: string }[] }).components.map((c) => `${c.type} ${c.name}`);
    const local = GRACE_SALE_ABI[0] as unknown as AbiFunction;
    expect(fields(local)).toEqual(fields(exported));
    expect(encodeFunctionData({ abi: GRACE_SALE_ABI, args: [1n] }).slice(0, 10)).toBe(toFunctionSelector(exported));
  });
  it('is told from the holder’s own order, and unread is never taken for either', async () => {
    expect(await readOrderByAnyone(chain({ getGraceSale: { live: true, byAnyone: true } }), D, 7n)).toBe(true);
    expect(await readOrderByAnyone(chain({ getGraceSale: { live: true, byAnyone: false } }), D, 7n)).toBe(false);
    expect(await readOrderByAnyone(chain({ getGraceSale: { live: false, byAnyone: false } }), D, 7n)).toBe(false);
    expect(await readOrderByAnyone(chain({}), D, 7n)).toBeNull();
  });
  it('is asked for only while an order is pending', async () => {
    expect(await readBorrowerRoute(chain({ positionRoute: 0 }), D, 2n, 7n)).toEqual({ lock: 0, swapOrderDead: null, orderByAnyone: null });
    const pending = chain({ positionRoute: 4, isPositionRouteDead: false, getGraceSale: { live: true, byAnyone: true } });
    expect(await readBorrowerRoute(pending, D, 2n, 7n)).toEqual({ lock: 4, swapOrderDead: false, orderByAnyone: true });
  });
});
