/**
 * #4531 — whether the rate typed for a new offer already crosses an offer
 * waiting on the other side of the same pair and term. A borrower crosses at
 * or above the lowest rate lenders ask; a lender at or below the highest
 * rate borrowers accept. The reader's own offers are left out: they cannot
 * take them. A fact only: the form changes nothing on it.
 */
import type { BookLink } from '../offers/bookLinks';
import type { BookRow } from '../offers/book';
import { deskLadder, type Market, type MarketBook } from '../desk/markets';

export interface WaitingRate {
  /** The best rate waiting on the other side; null when none is listed. */
  bestBps: bigint | null;
  crosses: boolean;
  /** Not every waiting offer was read, so a better one may exist. */
  partial: boolean;
}

export function waitingRate(
  book: MarketBook,
  market: Pick<Market, 'lending' | 'collateral' | 'durationDays'>,
  viewer: string,
  nowSec: number,
  links: ReadonlyMap<string, BookLink> | null,
  lender: boolean,
  rateBps: bigint,
): WaitingRate {
  const others = book.rows.filter((r: BookRow) => r.creator.toLowerCase() !== viewer.toLowerCase());
  const ladder = deskLadder(others, market, nowSec, links);
  const bestBps = lender ? ladder.bestBidBps : ladder.bestAskBps;
  const unlinked = others.some((r) => (links?.get(r.id.toString()) ?? 'unread') === 'unread');
  return {
    bestBps,
    crosses: bestBps !== null && (lender ? rateBps <= bestBps : rateBps >= bestBps),
    partial: book.more || book.unread > 0 || unlinked,
  };
}
