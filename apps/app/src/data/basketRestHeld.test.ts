import { describe, expect, it } from 'vitest';
import { ContractFunctionRevertedError, ContractFunctionExecutionError, BaseError } from 'viem';
import { readBasketRestHeld, readRestAfterClaim } from './basketRestHeld';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const WETH = '0x00000000000000000000000000000000000000e1' as `0x${string}`;
const WBTC = '0x00000000000000000000000000000000000000e2' as `0x${string}`;
const USDC = '0x00000000000000000000000000000000000000e3' as `0x${string}`;

const client = (impl: (args: { functionName: string; args: readonly unknown[] }) => unknown) => ({
  readContract: async (a: unknown) => impl(a as { functionName: string; args: readonly unknown[] }),
}) as never;

describe('readBasketRestHeld (#4537 C4 round 2)', () => {
  it('lists only the legs with a rest held, in leg order, from the chain’s own read', async () => {
    const got = await readBasketRestHeld(
      client(({ functionName, args }) => {
        expect(functionName).toBe('getBasketRestHeld');
        expect(args).toEqual([7n]);
        return [[WETH, WBTC, USDC], [5n, 0n, 9n]];
      }),
      DIAMOND,
      7,
    );
    expect(got).toEqual([
      { asset: WETH, amount: 5n },
      { asset: USDC, amount: 9n },
    ]);
  });

  it('reads a loan that is not a basket (empty lists) as nothing held', async () => {
    expect(await readBasketRestHeld(client(() => [[], []]), DIAMOND, 7)).toEqual([]);
  });

  it('reads a refused read as nothing held, and a transport failure as unconfirmed', async () => {
    const revert = new ContractFunctionExecutionError(
      new ContractFunctionRevertedError({ abi: [], functionName: 'getBasketRestHeld', data: '0xa9ad62f8' }) as unknown as BaseError,
      { abi: [], functionName: 'getBasketRestHeld', contractAddress: DIAMOND },
    );
    expect(await readBasketRestHeld(client(() => { throw revert; }), DIAMOND, 7)).toEqual([]);
    expect(await readBasketRestHeld(client(() => { throw new Error('fetch failed'); }), DIAMOND, 7)).toBe('unconfirmed');
  });
});

describe('readRestAfterClaim (#4537)', () => {
  it('reads what the claim left in the claim’s own block', async () => {
    const blocks: unknown[] = [];
    const at = (amounts: bigint[]) => ({
      readContract: async (a: { blockNumber?: bigint }) => {
        blocks.push(a.blockNumber);
        return [[WETH, WBTC], amounts];
      },
    }) as never;
    const held = [{ asset: WETH, amount: 5n }];
    expect(await readRestAfterClaim(at([0n, 4n]), DIAMOND, 7, 99n, held)).toBe('kept');
    expect(await readRestAfterClaim(at([0n, 0n]), DIAMOND, 7, 99n, held)).toBe('none');
    expect(await readRestAfterClaim(at([0n, 0n]), DIAMOND, 7, 99n, undefined)).toBe('none');
    expect(blocks).toEqual([99n, 99n, 99n]);
  });

  it('never calls a failed read finished', async () => {
    const down = client(() => { throw new Error('header not found'); });
    expect(await readRestAfterClaim(down, DIAMOND, 7, 99n, undefined)).toBe('unread');
  });

  it('asks nothing when the side held no rest before the claim', async () => {
    const never = client(() => { throw new Error('must not be read'); });
    expect(await readRestAfterClaim(never, DIAMOND, 7, 99n, [])).toBe('none');
  });
});
