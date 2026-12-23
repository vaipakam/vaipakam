/** #4537 part F (Codex #4623 r2): a chain-read offer row states its
 *  collateral shape, so a basket deep link routes to the basket screen
 *  while the indexer has not served the offer. */
import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';
import { readCollateralLegsLive } from './chainPositions';
import type { IndexedOffer } from './indexer';

const DIAMOND = '0x00000000000000000000000000000000000000dd' as const;
const ZERO = '0x0000000000000000000000000000000000000000';
const row = (collateralAsset: string) => ({ collateralAsset }) as IndexedOffer;
const client = (answer: () => unknown) =>
  ({ readContract: async () => answer() }) as unknown as PublicClient;

describe('readCollateralLegsLive', () => {
  it('a row with a single collateral asset is single, and is not asked', async () => {
    let asked = false;
    const c = client(() => {
      asked = true;
      return [1, []];
    });
    expect(await readCollateralLegsLive(c, DIAMOND, row('0x00000000000000000000000000000000000000a1'), 1)).toBeNull();
    expect(asked).toBe(false);
  });
  it('a basket answer carries its legs', async () => {
    const c = client(() => [
      1,
      [{ asset: '0xa1', amount: 5n, openingCapBps: 0, lenderCapBps: 7000, minLineBps: 0 }],
    ]);
    const got = await readCollateralLegsLive(c, DIAMOND, row(ZERO), 1);
    expect(got).toMatchObject({ state: 'read', found: 'basket', legs: [{ asset: '0xa1', amount: '5', lenderCapBps: 7000 }] });
  });
  it('a failed read is unknown, never single', async () => {
    const c = client(() => {
      throw new Error('rpc down');
    });
    expect(await readCollateralLegsLive(c, DIAMOND, row(ZERO), 1)).toEqual({ state: 'not-read' });
  });
});
