import { describe, expect, it } from 'vitest';
import { amountTokens, readLoanTokens, withLoanTokens, type LoanTokens } from './loanTokens';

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
