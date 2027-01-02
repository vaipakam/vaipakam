/**
 * The live sale listing an offer's collateral carries, read from the chain.
 *
 * A borrower may list the collateral NFT for sale while their offer is open
 * (`OfferParallelSaleFacet`). The offer then names the listing's order hash,
 * and accepting the offer takes the loan with that listing on it. A review
 * has to show what the listing says (its price, that the price is fixed, and
 * when it ends), not only that one exists.
 *
 * Two answers, read at one block. Whether the listing still stands is the
 * Diamond's (`offerListing`): the offer keeps the order's hash after the
 * position it was posted for moved, closed or was replaced. The price and the
 * end are the listing executor's own record of the order
 * (`CollateralListingExecutor.offerContext`). Neither shows that a
 * marketplace displays the listing, so no caller may claim that.
 */
import type { Address, Hex, PublicClient } from 'viem';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** `PrepayTypes.GTC_SEAPORT_END_TIME`: the span, in seconds, an offer with no
 *  expiry of its own gives its listing. */
const OPEN_ENDED_SPAN = 100n * 365n * 86_400n;

const NO_HASH = /^0x0*$/;

export const LISTING_DIAMOND_ABI = [
  {
    type: 'function',
    name: 'offerListing',
    stateMutability: 'view',
    inputs: [{ name: 'offerId', type: 'uint96' }],
    outputs: [
      { name: 'orderHash', type: 'bytes32' },
      { name: 'live', type: 'bool' },
      { name: 'seller', type: 'address' },
      { name: 'loanId', type: 'uint256' },
      { name: 'fillable', type: 'bool' },
      { name: 'opensAt', type: 'uint256' },
    ],
  },
  {
    type: 'function',
    name: 'getCollateralListingExecutor',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
  },
] as const;

/** `CollateralListingExecutor.offerContext`, the public getter of the
 *  `OfferContext` struct, in its declared field order. */
export const OFFER_CONTEXT_ABI = [
  {
    type: 'function',
    name: 'offerContext',
    stateMutability: 'view',
    inputs: [{ name: 'orderHash', type: 'bytes32' }],
    outputs: [
      { name: 'offerId', type: 'uint96' },
      { name: 'conduit', type: 'address' },
      { name: 'conduitKey', type: 'bytes32' },
      { name: 'salt', type: 'uint256' },
      { name: 'startTime', type: 'uint64' },
      { name: 'askPrice', type: 'uint192' },
      { name: 'endTime', type: 'uint64' },
      { name: 'principalAsset', type: 'address' },
      { name: 'mode', type: 'uint8' },
      { name: 'borrowerVault', type: 'address' },
      { name: 'borrowerWallet', type: 'address' },
      { name: 'collateralAsset', type: 'address' },
      { name: 'collateralAssetType', type: 'uint8' },
      { name: 'collateralTokenId', type: 'uint256' },
      { name: 'collateralQuantity', type: 'uint256' },
    ],
  },
] as const;

/** `PrepayTypes.PREPAY_MODE_PRE_LOAN_FIXED_PRICE`. */
const MODE_PRE_LOAN_FIXED_PRICE = 4;

export type ParallelListing =
  /** The record could not be read: nothing is known about the listing. */
  | { kind: 'unread' }
  /** The chain holds no such listing for this offer. */
  | { kind: 'not-found' }
  /** It is on the offer's record and can no longer sell the collateral. */
  | { kind: 'ended' }
  | {
      kind: 'listed';
      /** What a buyer pays, in base units of `priceAsset`. */
      price: bigint;
      priceAsset: Address;
      /** Unix seconds the listing ends, or null when it was made without an
       *  end of its own. */
      endsAt: bigint | null;
      /** False when the record is of a kind this code does not know, so the
       *  price may not be fixed. */
      fixedPrice: boolean;
    };

/** Read the listing `orderHash` names on offer `offerId`. */
export async function readParallelListing(
  client: Pick<PublicClient, 'readContract' | 'getBlockNumber'>,
  diamond: Address,
  offerId: bigint,
  orderHash: Hex,
  blockNumber?: bigint,
): Promise<ParallelListing> {
  try {
    const at = { blockNumber: blockNumber ?? (await client.getBlockNumber({ cacheTime: 0 })) };
    const [standing, executor] = await Promise.all([
      client.readContract({ address: diamond, abi: LISTING_DIAMOND_ABI, functionName: 'offerListing', args: [offerId], ...at }),
      client.readContract({ address: diamond, abi: LISTING_DIAMOND_ABI, functionName: 'getCollateralListingExecutor', ...at }),
    ]);
    const [recordedHash, live] = standing;
    if (NO_HASH.test(recordedHash) || recordedHash.toLowerCase() !== orderHash.toLowerCase()) return { kind: 'not-found' };
    if (!live) return { kind: 'ended' };
    if (executor.toLowerCase() === ZERO_ADDRESS) return { kind: 'not-found' };
    const c = await client.readContract({
      address: executor,
      abi: OFFER_CONTEXT_ABI,
      functionName: 'offerContext',
      args: [orderHash],
      ...at,
    });
    const [recordedOffer, , , , startTime, price, endTime, priceAsset, mode] = c;
    if (recordedOffer === 0n || recordedOffer !== offerId) return { kind: 'not-found' };
    return {
      kind: 'listed',
      price,
      priceAsset,
      endsAt: endTime - startTime >= OPEN_ENDED_SPAN ? null : endTime,
      fixedPrice: mode === MODE_PRE_LOAN_FIXED_PRICE,
    };
  } catch {
    return { kind: 'unread' };
  }
}
