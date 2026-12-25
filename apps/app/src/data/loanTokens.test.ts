import { describe, expect, it } from 'vitest';
import { copy } from '../content/copy';
import { amountTokens, assertCollateralTokenLive, readLoanTokens, sameCollateral, withLoanTokens, type LoanTokens } from './loanTokens';

const A = '0x' + '11'.repeat(20);
const B = '0x' + '22'.repeat(20);
const tokens: LoanTokens = {
  lendingAsset: A, assetType: 0, tokenId: '0', collateralAsset: B, collateralAssetType: 0, collateralTokenId: '0',
  collateralAmount: '40',
};

describe('the tokens a loan is in', () => {
  it('come from the loan record on chain', async () => {
    const client = {
      readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
        expect([functionName, args]).toEqual(['getLoanDetails', [7n]]);
        return {
          principalAsset: A, assetType: 0, tokenId: 0n, collateralAsset: B, collateralAssetType: 0, collateralTokenId: 0n,
          collateralAmount: 40n, principal: 5n,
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
          principalAsset: A, assetType: 0, tokenId: 0n, collateralAsset: B, collateralAssetType: 0, collateralTokenId: 0n, collateralAmount: 40n, ...over,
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
    const row = { ...tokens, lendingAsset: '0xold', principal: '9' };
    expect(withLoanTokens(row, tokens)).toEqual({ ...tokens, principal: '9' });
    expect(withLoanTokens(row, undefined)).toBe(row);
    expect(withLoanTokens(null, tokens)).toBeNull();
  });

  it('keep a collateral amount with the token it is of', () => {
    // The row knows the same collateral: its own amount stands.
    expect(withLoanTokens({ ...tokens, collateralAmount: '55' }, tokens).collateralAmount).toBe('55');
    // The row still names the collateral the loan held before.
    expect(withLoanTokens({ ...tokens, collateralAsset: A, collateralAmount: '55' }, tokens)).toMatchObject({
      collateralAsset: B,
      collateralAmount: '40',
    });
    expect(sameCollateral({ ...tokens, collateralAsset: B.toUpperCase().replace('0X', '0x') }, tokens)).toBe(true);
    expect(sameCollateral({ ...tokens, collateralAssetType: 1 }, tokens)).toBe(false);
  });

  it('give no token to type against until they are read, nor for an NFT side', () => {
    expect(amountTokens(undefined)).toEqual({});
    expect(amountTokens(tokens)).toEqual({ principal: A, collateral: B });
    expect(amountTokens({ ...tokens, assetType: 1 }).principal).toBeUndefined();
    expect(amountTokens({ ...tokens, collateralAssetType: 2 }).collateral).toBeUndefined();
  });
});
