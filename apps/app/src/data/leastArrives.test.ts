import { describe, expect, it } from 'vitest';
import { ContractFunctionExecutionError, ContractFunctionRevertedError, HttpRequestError, encodeErrorResult, type Abi } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { shortDelivery, wouldArriveShort } from './leastArrives';

const abi = DIAMOND_ABI_VIEM as Abi;
const TOKEN = `0x${'11'.repeat(20)}` as const;
const ME = `0x${'22'.repeat(20)}` as const;
const DIAMOND = `0x${'33'.repeat(20)}` as const;

const refused = (errorName: string, args: readonly unknown[]) =>
  new ContractFunctionExecutionError(
    new ContractFunctionRevertedError({
      abi,
      data: encodeErrorResult({ abi, errorName, args } as never),
      functionName: 'withdrawFromVault',
    }),
    { abi, functionName: 'withdrawFromVault', args: [] },
  );
const client = (err: unknown) => ({ simulateContract: (async () => { if (err) throw err; }) as never });
const step = { functionName: 'withdrawFromVault', args: [] } as const;
const where = { diamond: DIAMOND, account: ME };

describe('a payment that would arrive short', () => {
  it('says what would arrive', async () => {
    const err = refused('TokenDeliveryShort', [TOKEN, 100n, 98n]);
    expect(shortDelivery(err)).toEqual({ delivered: 98n });
    expect(await wouldArriveShort(client(err), where, step)).toEqual({ delivered: 98n });
  });

  it('is not claimed for a run that passes, another refusal, or no answer', async () => {
    expect(await wouldArriveShort(client(null), where, step)).toBeNull();
    expect(await wouldArriveShort(client(refused('AmountZero', [])), where, step)).toBeNull();
    expect(await wouldArriveShort(client(new HttpRequestError({ url: 'http://x' })), where, step)).toBeNull();
    expect(shortDelivery(new Error('TokenDeliveryShort'))).toBeNull();
  });
});
