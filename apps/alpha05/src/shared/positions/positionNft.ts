/**
 * #3205 — alpha05's ONE door to the position NFTs: owners are read at the
 * PositionNFT and the open route at the Diamond, both named by the deployment
 * record of the Diamond. The rule lives in `@vaipakam/lib/positionNft`, which
 * refuses a record without `positionNFT` (#3321).
 */
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import {
  POSITION_ROUTE,
  PositionGoneError,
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
 *  `PositionGoneError` when the chain answered that there is none (never
 *  minted, or retired), and a read that failed as itself. */
export function readPositionOwnerFor(
  client: { readContract: (args: any) => Promise<unknown> },
  diamond: string,
  tokenId: bigint,
  blockNumber?: bigint,
): Promise<`0x${string}`> {
  return readPositionOwner(client, positionNftForDiamond(diamond), tokenId, blockNumber);
}

/** The LIVE holder of `tokenId`: `null` when the contract answers there is
 *  none (a token never minted, or a retired one), and a thrown error for any
 *  read that failed, a revert included, so the own rail moves on to its next
 *  source. */
export async function readLiveHolderOrNull(
  client: { readContract: (args: any) => Promise<unknown> },
  diamond: string,
  tokenId: bigint,
  blockNumber?: bigint,
): Promise<`0x${string}` | null> {
  try {
    return await readPositionOwnerFor(client, diamond, tokenId, blockNumber);
  } catch (e) {
    if (e instanceof PositionGoneError) return null;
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
 *  source throws, as every read on the own rail does. `orderGivesWay` is the
 *  protocol's answer for the step asked about: true when that step takes the
 *  order down, false when the order refuses it, null when no order is
 *  pending or it was not read. */
export interface BorrowerRoute {
  lock: number | null;
  swapOrderDead: boolean | null;
  orderGivesWay: boolean | null;
}

/** `LibLiveOrder.OrderEnd`, the steps this app asks about. */
export const ORDER_STEP = { RepaidInFull: 1, RepaidInPart: 2, CollateralAdded: 4, CollateralWithdrawn: 10 } as const;

/** The step a review is about, and whose step it is. */
export interface OrderAsk {
  loanId: bigint;
  step: (typeof ORDER_STEP)[keyof typeof ORDER_STEP];
  by: `0x${string}`;
}

export async function readBorrowerRoute(
  client: { readContract: (args: any) => Promise<unknown> },
  diamond: string,
  tokenId: bigint,
  ask: OrderAsk,
  blockNumber?: bigint,
): Promise<BorrowerRoute> {
  const raw = await answerOrNull(client.readContract({ ...positionRouteCallFor(diamond, tokenId), blockNumber }));
  const lock = raw === null ? null : Number(raw);
  if (lock !== POSITION_ROUTE.SwapToRepayIntent) return { lock, swapOrderDead: null, orderGivesWay: null };
  const [dead, orderGivesWay] = await Promise.all([
    answerOrNull(client.readContract({ ...positionRouteDeadCallFor(diamond, tokenId, lock), blockNumber }) as Promise<boolean>),
    readOrderGivesWay(client, diamond, ask, blockNumber),
  ]);
  return { lock, swapOrderDead: dead, orderGivesWay };
}

/** `GraceSaleFacet.orderStopsStep`, written out so the page does not carry
 *  that facet's whole ABI; a test holds it to the exported one. */
export const ORDER_STOPS_ABI = parseAbi(['function orderStopsStep(uint256 loanId, uint8 step, address by) view returns (bool)']);

/** Whether the loan's pending order comes down for this step (the one rule,
 *  `LibLiveOrder`), or refuses it; null when it could not be read. */
export async function readOrderGivesWay(client: { readContract: (args: any) => Promise<unknown> }, diamond: string, ask: OrderAsk, blockNumber?: bigint): Promise<boolean | null> {
  const stops = await answerOrNull(client.readContract({ address: diamond, abi: ORDER_STOPS_ABI, functionName: 'orderStopsStep', args: [ask.loanId, ask.step, ask.by], blockNumber }));
  return stops === null ? null : stops !== true;
}

/** {readOrderGivesWay} for the steps the loan page offers the holder. */
export async function readOrderAnswers(client: { readContract: (args: any) => Promise<unknown> }, diamond: string, loanId: bigint, by: `0x${string}`, blockNumber?: bigint) {
  const ask = (step: OrderAsk['step']) => readOrderGivesWay(client, diamond, { loanId, step, by }, blockNumber);
  const [full, part, back] = await Promise.all([ask(ORDER_STEP.RepaidInFull), ask(ORDER_STEP.RepaidInPart), ask(ORDER_STEP.CollateralWithdrawn)]);
  return { full, part, back };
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
