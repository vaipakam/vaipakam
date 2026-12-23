import { BaseError, ContractFunctionRevertedError, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import { readAssetsPaused, readTopUpPriced } from './loanTokens';

const D = '0x00000000000000000000000000000000000000d1' as const;
const T = '0x00000000000000000000000000000000000000a1' as const;
const refused = () => new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: parseAbi(['function f()']), functionName: 'f' }) });

function client(answers: Record<string, unknown>) {
  const asked: string[] = [];
  const c = {
    readContract: async ({ functionName }: { functionName: string }) => {
      asked.push(functionName);
      const a = answers[functionName];
      if (a instanceof Error) throw a;
      return a;
    },
  } as never;
  return { c, asked };
}

describe('readTopUpPriced', () => {
  it('reads only the price for a loan opened on liquid collateral, never live depth', async () => {
    const { c, asked } = client({ getAssetPrice: [1n, 8], checkLiquidity: 1 });
    expect(await readTopUpPriced(c, D, { collateralAsset: T, collateralLiquidity: 0 })).toBe(true);
    expect(asked).toEqual(['getAssetPrice']);
    expect(await readTopUpPriced(client({ getAssetPrice: refused() }).c, D, { collateralAsset: T, collateralLiquidity: 0 })).toBe(false);
  });
  it('asks the live check for any other loan', async () => {
    expect(await readTopUpPriced(client({ checkLiquidity: 0 }).c, D, { collateralAsset: T, collateralLiquidity: 1 })).toBe(true);
    expect(await readTopUpPriced(client({ checkLiquidity: 1 }).c, D, { collateralAsset: T, collateralLiquidity: 1 })).toBe(false);
    expect(await readTopUpPriced(client({ checkLiquidity: refused() }).c, D, { collateralAsset: T, collateralLiquidity: 1 })).toBeNull();
  });
  it('leaves a source that failed to the caller, never as an answer', async () => {
    await expect(readTopUpPriced(client({ getAssetPrice: new Error('timeout') }).c, D, { collateralAsset: T, collateralLiquidity: 0 })).rejects.toThrow('timeout');
  });
});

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
