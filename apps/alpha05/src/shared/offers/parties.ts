/**
 * Who an offer answers to: the one holder rule of the protocol
 * (`LibOfferRefund.holderOf`), and the wallets an acceptance is screened for.
 */
import type { PublicClient } from 'viem';
import type { CopyAccess } from '../copy/useCopy';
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

/** The other side of an acceptance: the wallet the loan or rental will belong
 *  to (`holder`, null when it could not be read), and the wallet that posted
 *  the offer and whose vault funds it. */
export interface Counterparty {
  holder: Hex | null;
  creator: Hex;
}

/** {@link readOfferHolder} for a review. A failed read is said to be unread;
 *  the creator never stands in for it. */
export async function readCounterparty(holder: Promise<Hex>, creator: Hex): Promise<Counterparty> {
  return { holder: await holder.catch(() => null), creator };
}

/** The other side as a review names it. */
export function counterpartyText(p: Counterparty, copy: Pick<CopyAccess, 'format'>): string {
  if (p.holder === null) return copy.format('counterparty.unread', { creator: p.creator });
  if (p.holder.toLowerCase() === p.creator.toLowerCase()) return p.creator;
  return copy.format('counterparty.moved', { holder: p.holder, creator: p.creator });
}

/** Whether two reads name the same other side. */
export const sameCounterparty = (a: Counterparty, b: Counterparty): boolean =>
  a.holder?.toLowerCase() === b.holder?.toLowerCase() && a.creator.toLowerCase() === b.creator.toLowerCase();

/** The offer's side of an acceptance: its creator and its holder now, each
 *  once. The protocol's opening screen covers both beside the acceptor. */
export async function readOfferSide(c: PublicClient, diamond: Hex, o: OfferOwnership, blockNumber?: bigint): Promise<Hex[]> {
  const holder = await readOfferHolder(c, diamond, o, blockNumber);
  return holder.toLowerCase() === o.creator.toLowerCase() ? [o.creator] : [o.creator, holder];
}
