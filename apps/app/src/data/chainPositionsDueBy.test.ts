/** #4734 — a chain-read offer row carries its due date, so its term is the
 *  whole days left to it, whichever live reader built the row. */
import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';
import { readOfferRowLive, readOfferRowsBatchLive, readOwnOfferRowsLive } from './chainPositions';
import { deskRowTerm } from './desk';

const DIAMOND = '0x00000000000000000000000000000000000000dd' as const;
const ASSET = '0x00000000000000000000000000000000000000a1';
const NOW = Math.floor(Date.now() / 1000);
/** Stored as 30 days; 28 whole days are left to the date. */
const DUE = BigInt(NOW + 28 * 86_400 + 3_600);

const offer = (over: Record<string, unknown> = {}) => ({
  creator: ASSET, offerType: 1, lendingAsset: ASSET, collateralAsset: ASSET, assetType: 0, collateralAssetType: 0,
  principalLiquidity: 0, collateralLiquidity: 0, tokenId: 0n, collateralTokenId: 0n, quantity: 0n, collateralQuantity: 0n,
  amount: 1n, amountMax: 1n, amountFilled: 0n, interestRateBps: 0n, interestRateBpsMax: 0n, collateralAmount: 1n,
  durationDays: 30n, positionTokenId: 1n, prepayAsset: ASSET, createdAt: 1n, expiresAt: 0n, fillMode: 0, ...over,
});
function client(dueBy: (id: bigint) => bigint, views: (id: bigint) => Record<string, unknown> = () => offer({ state: 0 })) {
  const asked: string[] = [];
  const readContract = async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
    asked.push(functionName);
    if (functionName === 'getOffer') return offer({ dueBy: dueBy(args[0] as bigint) });
    if (functionName === 'getOffersWithState') return (args[0] as bigint[]).map(views);
    if (functionName === 'getOfferState') return 0;
    return [[7n], 1n];
  };
  return { asked, c: { readContract } as unknown as PublicClient };
}

describe('a dated request read from the chain', () => {
  it('shows the days left to its date from both live readers', async () => {
    const one = await readOfferRowLive(client(() => DUE).c, DIAMOND, 1, 7);
    const [many] = await readOfferRowsBatchLive(client(() => DUE).c, DIAMOND, 1, [7]);
    for (const row of [one!, many!]) {
      expect(row.dueBy).toBe(Number(DUE));
      expect(deskRowTerm(row, NOW)).toBe(28);
    }
  });
  it('an undated request keeps its term, and a lender offer is not asked for a date', async () => {
    const [undated] = await readOfferRowsBatchLive(client(() => 0n).c, DIAMOND, 1, [7]);
    expect(deskRowTerm(undated!, NOW)).toBe(30);
    const lender = client(() => DUE, () => offer({ state: 0, offerType: 0 }));
    const [row] = await readOfferRowsBatchLive(lender.c, DIAMOND, 1, [7]);
    expect(row!.dueBy).toBe(0);
    expect(lender.asked).toEqual(['getOffersWithState']);
  });
  it('a date that could not be read fails the read: no row states the stored term', async () => {
    const down = () => client(() => { throw new Error('down'); }).c;
    await expect(readOfferRowsBatchLive(down(), DIAMOND, 1, [7])).rejects.toThrow(/due date could not be read/);
    expect(await readOwnOfferRowsLive(down(), DIAMOND, 1, ASSET)).toBeNull();
  });
});
