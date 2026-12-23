import { BaseError, ContractFunctionRevertedError, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import { readAssetsPaused } from './loanTokens';

const D = '0x00000000000000000000000000000000000000d1' as const;
const T = '0x00000000000000000000000000000000000000a1' as const;
const refused = () => new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: parseAbi(['function f()']), functionName: 'f' }) });

describe('readAssetsPaused', () => {
  const P = '0x00000000000000000000000000000000000000a2' as const;
  const by = (principal: unknown, collateral: unknown) =>
    ({
      readContract: async ({ args }: { args: readonly string[] }) => {
        const a = args[0] === P ? principal : collateral;
        if (a instanceof Error) throw a;
        return a;
      },
    }) as never;
  const loan = { principalAsset: P, collateralAsset: T };
  it('is true for either token, false only when both read unpaused', async () => {
    expect(await readAssetsPaused(by(true, false), D, loan)).toBe(true);
    expect(await readAssetsPaused(by(refused(), true), D, loan)).toBe(true);
    expect(await readAssetsPaused(by(false, false), D, loan)).toBe(false);
    expect(await readAssetsPaused(by(refused(), false), D, loan)).toBeNull();
  });
});
