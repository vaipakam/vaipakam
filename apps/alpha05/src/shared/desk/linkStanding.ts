/**
 * #4811 — whether the order in a private link can still be taken, as its
 * landing page says it. The signed taker rule (`stageFor`) says WHO may take
 * it and WHEN; it says nothing of an order already filled, cancelled or
 * lapsed. That is the chain's standing on the order, read by the one reader
 * every list of signed orders uses (`readSignedStandings`), and the page
 * says "open to you" only when both answer yes.
 */
import type { CopyKey } from '../copy/useCopy';
import { fillable, type SignedStanding } from './mySignedOrders';

export type LinkStanding =
  /** The first read has not answered. */
  | { kind: 'checking' }
  /** The chain would still let someone take it. */
  | { kind: 'open' }
  /** The chain could not be asked just now. */
  | { kind: 'unknown' }
  /** No one can take it any more, and why. */
  | { kind: 'closed'; why: CopyKey };

const CLOSED_TEXT: Readonly<Partial<Record<SignedStanding, CopyKey>>> = {
  used: 'privateLink.closedUsed',
  'nonce-cancelled': 'privateLink.closedCancelled',
  'floor-cancelled': 'privateLink.closedCancelled',
  lapsed: 'privateLink.closedLapsed',
};

/** `standing` is the last answer; `failed` says the latest read gave none. A
 *  closed order never reopens, so that answer outlives a failed refresh; an
 *  open one does not. */
export function linkStanding(standing: SignedStanding | undefined, failed: boolean): LinkStanding {
  const why = standing === undefined ? undefined : CLOSED_TEXT[standing];
  if (why !== undefined) return { kind: 'closed', why };
  if (failed || standing === 'unread') return { kind: 'unknown' };
  if (standing === undefined) return { kind: 'checking' };
  return fillable(standing) ? { kind: 'open' } : { kind: 'unknown' };
}
