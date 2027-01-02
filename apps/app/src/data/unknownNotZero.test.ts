/**
 * #4641 — an unreadable figure shows as unknown, never zero. Only a
 * CONFIRMED missing route (the Diamond answering that it has no such
 * function) may read as "absent → zero / no record". Any other revert,
 * zero data included, is not knowledge and must reach the screen as a
 * failure so it renders unavailable.
 */
import { describe, expect, it } from 'vitest';
import { BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError } from 'viem';
import { isAbsentViewError } from './rewardExpiry';
import { readFeeEntitlement } from './tariff';

const DIAMOND = '0xd1a0000000000000000000000000000000000000' as const;

function genericRevert(): Error {
  const inner = new ContractFunctionRevertedError({ abi: [], data: undefined, functionName: 'getFeeEntitlement' });
  const err = new BaseError('reverted');
  (err as unknown as { walk: (fn: unknown) => unknown }).walk = () => inner;
  return err;
}
function zeroData(): Error {
  const inner = new ContractFunctionZeroDataError({ functionName: 'getFeeEntitlement' });
  const err = new BaseError('zero data');
  (err as unknown as { walk: (fn: unknown) => unknown }).walk = () => inner;
  return err;
}
function missingRoute(): Error {
  return new Error('execution reverted: FunctionDoesNotExist()');
}

describe('isAbsentViewError (#4641)', () => {
  it('only a confirmed missing route is absence', () => {
    expect(isAbsentViewError(missingRoute())).toBe(true);
    expect(isAbsentViewError(genericRevert())).toBe(false);
    expect(isAbsentViewError(zeroData())).toBe(false);
    expect(isAbsentViewError(new Error('fetch failed'))).toBe(false);
  });
});

describe('readFeeEntitlement (#4641)', () => {
  const client = (fail: () => Error) =>
    ({
      readContract: async () => {
        throw fail();
      },
    }) as never;

  it('a missing route reads as no record', async () => {
    await expect(readFeeEntitlement(client(missingRoute), DIAMOND, 1, 100)).resolves.toMatchObject({ stamped: false });
  });

  it('any other revert rethrows instead of reading as zero', async () => {
    await expect(readFeeEntitlement(client(genericRevert), DIAMOND, 1, 100)).rejects.toThrow('reverted');
    await expect(readFeeEntitlement(client(zeroData), DIAMOND, 1, 100)).rejects.toThrow('zero data');
  });
});
