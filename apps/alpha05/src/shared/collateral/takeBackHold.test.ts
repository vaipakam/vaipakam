import { describe, expect, it } from 'vitest';
import { ContractFunctionExecutionError, ContractFunctionRevertedError, encodeErrorResult, type Abi, type PublicClient } from 'viem';
import { PartialWithdrawalFacetABI } from '@vaipakam/contracts/abis';
import { readTakeBackHold } from './takeBackHold';

type Hex = `0x${string}`;
const ABI = PartialWithdrawalFacetABI as Abi;
const DIAMOND: Hex = '0x00000000000000000000000000000000000000d1';
const ME: Hex = '0x00000000000000000000000000000000000000e1';
const LEG: Hex = '0x00000000000000000000000000000000000000a1';

const reverting = (errorName: string, args: readonly unknown[], asked: unknown[] = []) =>
  ({
    simulateContract: async (req: { functionName: string }) => {
      asked.push(req);
      const data = encodeErrorResult({ abi: ABI, errorName, args });
      const cause = new ContractFunctionRevertedError({ abi: ABI, data, functionName: req.functionName });
      throw new ContractFunctionExecutionError(cause, { abi: ABI, functionName: req.functionName, args: [] });
    },
  }) as unknown as PublicClient;

describe('readTakeBackHold', () => {
  it('names a late loan, a missed interest payment, a lock and a paused asset', async () => {
    for (const [name, args] of [['LoanPastDue', [9n]], ['LoanInterestDue', [9n, 1n]], ['PositionNftsLocked', [ME]], ['ProtectedVaultLocked', [ME]], ['AssetPaused', [LEG]]] as const)
      expect((await readTakeBackHold(reverting(name, args), DIAMOND, 7n, ME, 5n))?.code).toBe(name);
  });
  it('is null when the loan needs the collateral it has', async () => {
    for (const name of ['HealthFactorTooLow', 'LTVExceeded']) expect(await readTakeBackHold(reverting(name, []), DIAMOND, 7n, ME, 5n)).toBeNull();
  });
  it('asks as the holder, for one asset of a basket when named', async () => {
    const asked: unknown[] = [];
    await readTakeBackHold(reverting('LTVExceeded', [], asked), DIAMOND, 7n, ME, 5n, LEG);
    expect(asked[0]).toMatchObject({ functionName: 'withdrawBasketCollateral', args: [7n, LEG, 1n], account: ME, blockNumber: 5n });
  });
  it('passes on a source that could not answer', async () => {
    const down = { simulateContract: async () => { throw new Error('timeout'); } } as unknown as PublicClient;
    await expect(readTakeBackHold(down, DIAMOND, 7n, ME, 5n)).rejects.toThrow('timeout');
  });
});
