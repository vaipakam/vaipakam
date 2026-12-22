import { describe, expect, it } from 'vitest';
import { copy } from '../content/copy';
import { amountTokens, assertCollateralTokenLive, readLoanTokens, withLoanTokens, type LoanTokens } from './loanTokens';

const A = '0x' + '11'.repeat(20);
const B = '0x' + '22'.repeat(20);
const tokens: LoanTokens = {
  lendingAsset: A, assetType: 0, tokenId: '0', collateralAsset: B, collateralAssetType: 0, collateralTokenId: '0',
};

describe('the tokens a loan is in', () => {
  it('come from the loan record on chain', async () => {
    const client = {
      readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
        expect([functionName, args]).toEqual(['getLoanDetails', [7n]]);
        return {
          principalAsset: A, assetType: 0, tokenId: 0n, collateralAsset: B, collateralAssetType: 0, collateralTokenId: 0n,
          principal: 5n,
        };
      },
    };
    expect(await readLoanTokens(client as never, A as `0x${string}`, 7)).toEqual(tokens);
  });

  it('stop a collateral step when the loan’s collateral token is not the one the amount was typed for', async () => {
    let refreshed = 0;
    const holding = (over: Record<string, unknown>) => ({
      client: {
        readContract: async () => ({
          principalAsset: A, assetType: 0, tokenId: 0n, collateralAsset: B, collateralAssetType: 0, collateralTokenId: 0n, ...over,
        }),
      } as never,
      diamond: A as `0x${string}`,
      loanId: 7,
      expected: tokens,
      onChanged: () => void refreshed++,
    });
    await expect(assertCollateralTokenLive(holding({ collateralAsset: B.toUpperCase().replace('0X', '0x') }))).resolves.toBeUndefined();
    await expect(assertCollateralTokenLive(holding({ collateralAsset: A }))).rejects.toThrow(copy.errors.collateralTokenChanged);
    await expect(assertCollateralTokenLive(holding({ collateralAssetType: 1 }))).rejects.toThrow(copy.errors.collateralTokenChanged);
    expect(refreshed).toBe(2);
    const failing = { ...holding({}), client: { readContract: async () => { throw new Error('no answer'); } } as never };
    await expect(assertCollateralTokenLive(failing)).rejects.toThrow('no answer');
  });

  it('replace the row’s own and nothing else', () => {
    const row = { ...tokens, lendingAsset: '0xold', collateralAsset: '0xold', principal: '9' };
    expect(withLoanTokens(row, tokens)).toEqual({ ...tokens, principal: '9' });
    expect(withLoanTokens(row, undefined)).toBe(row);
    expect(withLoanTokens(null, tokens)).toBeNull();
  });

  it('give no token to type against until they are read, nor for an NFT side', () => {
    expect(amountTokens(undefined)).toEqual({});
    expect(amountTokens(tokens)).toEqual({ principal: A, collateral: B });
    expect(amountTokens({ ...tokens, assetType: 1 }).principal).toBeUndefined();
    expect(amountTokens({ ...tokens, collateralAssetType: 2 }).collateral).toBeUndefined();
  });
});
