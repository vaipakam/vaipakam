/**
 * #3205 — alpha05's ONE door to the position NFTs: owners are read at the
 * PositionNFT and the open route at the Diamond, both named by the deployment
 * record of the Diamond. The rule lives in `@vaipakam/lib/positionNft`, which
 * refuses a record without `positionNFT` (#3321).
 */
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import {
  POSITION_ROUTE,
  PositionRetiredError,
  positionNftSurfaceForDiamond,
  positionRouteCall,
  positionRouteDeadCall,
  readPositionOwner,
  type PositionNftSurface,
} from '@vaipakam/lib/positionNft';
import { parseAbi, zeroAddress } from 'viem';
import { NFT_ABI } from '../nft/nft';
import { answerOrNull } from '../reads/answer';

/** The surface of the chain whose Diamond is `diamond`; throws when no
 *  record names it, or when its record names no PositionNFT. */
export function positionNftForDiamond(diamond: string): PositionNftSurface {
  const s = positionNftSurfaceForDiamond(diamond, DEPLOYMENTS);
  if (!s) throw new Error(`no deployment record names Diamond ${diamond}`);
  return s;
}

/** The LIVE holder of `tokenId` (both reads at `blockNumber`). Throws a
 *  revert for a never-minted token, a `PositionRetiredError` for a retired
 *  one, a transport failure as itself. */
export function readPositionOwnerFor(
  client: { readContract: (args: any) => Promise<unknown> },
  diamond: string,
  tokenId: bigint,
  blockNumber?: bigint,
): Promise<`0x${string}`> {
  return readPositionOwner(client, positionNftForDiamond(diamond), tokenId, blockNumber);
}

/** The LIVE holder of `tokenId` under the one read rule (`answerOrNull`):
 *  `null` when the contract answers there is none (a revert for a token never
 *  minted, or a retired token), and a thrown error when the source
 *  itself failed, so the own rail moves on to its next source. */
export async function readLiveHolderOrNull(
  client: { readContract: (args: any) => Promise<unknown> },
  diamond: string,
  tokenId: bigint,
  blockNumber?: bigint,
): Promise<`0x${string}` | null> {
  try {
    return await answerOrNull(readPositionOwnerFor(client, diamond, tokenId, blockNumber));
  } catch (e) {
    if (e instanceof PositionRetiredError) return null;
    throw e;
  }
}

/** The open route on `tokenId` (`positionRoute` on the Diamond). */
export function positionRouteCallFor(diamond: string, tokenId: bigint) {
  return positionRouteCall(positionNftForDiamond(diamond), tokenId);
}

/** #4245 — whether the `reason` route on `tokenId` can no longer complete
 *  (`isPositionRouteDead` on the Diamond). */
export function positionRouteDeadCallFor(diamond: string, tokenId: bigint, reason: number) {
  return positionRouteDeadCall(positionNftForDiamond(diamond), tokenId, reason);
}

/** The borrower position's open route (`lock`, a `POSITION_ROUTE`
 *  ordinal) and, when that route is a pending swap-to-repay order, whether
 *  the order can no longer fill because the position moved after it was
 *  placed (`swapOrderDead`, #4245). Each null when the contract gave no
 *  answer; `swapOrderDead` is also null when no order is pending. A failed
 *  source throws, as every read on the own rail does. `orderByAnyone` says
 *  the pending order is one anyone may post in the grace period (#3334),
 *  which a repayment or added collateral takes down; null when no order is
 *  pending or it was not read. */
export interface BorrowerRoute {
  lock: number | null;
  swapOrderDead: boolean | null;
  orderByAnyone: boolean | null;
}

export async function readBorrowerRoute(
  client: { readContract: (args: any) => Promise<unknown> },
  diamond: string,
  tokenId: bigint,
  loanId: bigint,
  blockNumber?: bigint,
): Promise<BorrowerRoute> {
  const raw = await answerOrNull(client.readContract({ ...positionRouteCallFor(diamond, tokenId), blockNumber }));
  const lock = raw === null ? null : Number(raw);
  if (lock !== POSITION_ROUTE.SwapToRepayIntent) return { lock, swapOrderDead: null, orderByAnyone: null };
  const [dead, orderByAnyone] = await Promise.all([
    answerOrNull(client.readContract({ ...positionRouteDeadCallFor(diamond, tokenId, lock), blockNumber }) as Promise<boolean>),
    readOrderByAnyone(client, diamond, loanId, blockNumber),
  ]);
  return { lock, swapOrderDead: dead, orderByAnyone };
}

/** `GraceSaleQuoteFacet.getGraceSale`, written out so the page does not carry
 *  that facet's whole ABI; a test holds it to the exported one. */
export const GRACE_SALE_ABI = parseAbi([
  'struct GraceSaleView { bool live; bool byAnyone; bytes32 orderHash; uint256 lot; uint64 startTime; uint64 endTime; uint256 startPrice; uint256 minPrice; uint256 floorNow; uint256 priceNow; uint256 guardedBound; uint8 route; uint8 sizing; address namedTaker; bool namedTakerRefused; }',
  'function getGraceSale(uint256 loanId) view returns (GraceSaleView v)',
]);

/** Whether the loan's pending order was posted by anyone in its grace
 *  period, as opposed to by the holder; null when it could not be read. */
export async function readOrderByAnyone(
  client: { readContract: (args: any) => Promise<unknown> },
  diamond: string,
  loanId: bigint,
  blockNumber?: bigint,
): Promise<boolean | null> {
  const v = (await answerOrNull(client.readContract({ address: diamond, abi: GRACE_SALE_ABI, functionName: 'getGraceSale', args: [loanId], blockNumber }))) as {
    live: boolean;
    byAnyone: boolean;
  } | null;
  return v === null ? null : v.live && v.byAnyone;
}

/** #3721 — the address `tokenId` is approved for transfer to (`getApproved`
 *  on the PositionNFT, at `blockNumber`), `'none'` when there is none, or
 *  `null` when the token answers with a refusal (never minted, or retired).
 *  A failed source throws, so the own rail moves on to its next source. */
export async function readTokenApprovalOrNull(
  client: { readContract: (args: any) => Promise<unknown> },
  diamond: string,
  tokenId: bigint,
  blockNumber?: bigint,
): Promise<`0x${string}` | 'none' | null> {
  const nft = positionNftForDiamond(diamond).nft;
  const at = blockNumber === undefined ? {} : { blockNumber };
  const to = (await answerOrNull(client.readContract({ address: nft, abi: NFT_ABI, functionName: 'getApproved', args: [tokenId], ...at }))) as `0x${string}` | null;
  if (to === null) return null;
  return to.toLowerCase() === zeroAddress ? 'none' : to;
}

/** #3721 — the call that removes `tokenId`'s single-token approval. */
export function clearTokenApprovalCall(diamond: string, tokenId: bigint) {
  return { address: positionNftForDiamond(diamond).nft, abi: NFT_ABI, functionName: 'approve' as const, args: [zeroAddress, tokenId] as const };
}
