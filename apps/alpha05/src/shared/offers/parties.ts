/**
 * Who an offer answers to: the one holder rule of the protocol
 * (`LibOfferRefund.holderOf`), and the wallets an acceptance is screened for.
 */
import type { PublicClient } from 'viem';
import { readLiveHolderOrNull } from '../positions/positionNft';

type Hex = `0x${string}`;

export interface OfferOwnership {
  creator: Hex;
  positionTokenId: bigint;
  refinanceTargetLoanId: bigint;
}

/** The wallet that holds the offer now: its position token's holder, or its
 *  creator where it carries no token, for a refinance request, and where the
 *  token has no holder. */
export async function readOfferHolder(c: PublicClient, diamond: Hex, o: OfferOwnership, blockNumber?: bigint): Promise<Hex> {
  if (o.positionTokenId === 0n || o.refinanceTargetLoanId !== 0n) return o.creator;
  return (await readLiveHolderOrNull(c, diamond, o.positionTokenId, blockNumber)) ?? o.creator;
}

/** The offer's side of an acceptance: its creator and its holder now, each
 *  once. The protocol's opening screen covers both beside the acceptor. */
export async function readOfferSide(c: PublicClient, diamond: Hex, o: OfferOwnership, blockNumber?: bigint): Promise<Hex[]> {
  const holder = await readOfferHolder(c, diamond, o, blockNumber);
  return holder.toLowerCase() === o.creator.toLowerCase() ? [o.creator] : [o.creator, holder];
}
