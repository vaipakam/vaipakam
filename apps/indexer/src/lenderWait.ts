/**
 * #4145 part 1 — how long lender offers took to fill, per pair. The pure half:
 * the rule that turns posted offers into the figure. The pass that reads the
 * rows and writes the daily figure is `lenderWaitRoutes.ts`.
 *
 * THE FIGURE. For one pair (lending asset, collateral asset) and one window
 * (the last 30 or 90 days before the moment it is computed for):
 *
 *  - every lender offer POSTED in the window, from the on-chain book and from
 *    the signed-offer book, is counted once;
 *  - each is FILLED (its first loan opened by then), CANCELLED, EXPIRED or
 *    still OPEN, in that order of precedence;
 *  - the time to fill is the first fill's time less the posting time, and the
 *    figure states its median and its quartiles over the filled offers.
 *
 * The cancelled, expired and open counts are stated beside the times, because
 * the times alone describe only the offers that filled: a pair where most
 * offers never fill would otherwise read as fast.
 *
 * WHAT IS LEFT OUT, each counted on its own line where it can be:
 *
 *  - An offer made at the moment it filled (a signed offer, a standing-
 *    instruction or instant-market slice, a collection slice): it was never on
 *    the book waiting, so it says nothing about waiting. It is recognised by
 *    its first loan opening in the block the offer was created in. Its signed
 *    original, where there is one, is counted from the signed book instead.
 *  - An offer whose first fill was taken by the wallet that posted it (one
 *    address on both sides): `oneAddress`. Such a fill says nothing about how
 *    long a lender waits for a borrower, and counting it would let one wallet
 *    set the figure.
 *  - A signed order reserved for one wallet or a list (#4810) joins the
 *    market only when it opens to everyone: it is counted as posted at that
 *    time, with whatever its reserved takers left of it, and its first fill is
 *    the first one after that. One used up, cancelled or expired before then
 *    never waited in the market and goes on its own line, `endedHeld`; one
 *    still reserved is not counted yet.
 *  - Sale, offset and refinance vehicles, stubs and non-ERC-20 legs: they are
 *    not lending offers waiting for a borrower (the pass's query leaves them
 *    out).
 *
 * WORDS. Time waiting and time to fill. Never a forecast, an expected time, a
 * yield or a ranking: the figure is what happened in the window it names.
 */

export const DAY = 86_400;

/** The windows the figure is stated for, in days. */
export const WAIT_WINDOWS = [30, 90] as const;
export type WaitWindow = (typeof WAIT_WINDOWS)[number];

/** Below this many counted offers in a window the figure shows no number. */
export const MIN_POSTED = 10;

/** What became of a counted offer by the moment the figure is computed for. */
export type WaitOutcome = 'filled' | 'cancelled' | 'expired' | 'open';

/** One posted lender offer, from either book, as the rule reads it. */
export interface WaitOffer {
  /** Lower-case lending asset. */
  lendingAsset: string;
  /** Lower-case collateral asset. */
  collateralAsset: string;
  /** Lower-case wallet that posted it. */
  creator: string;
  /** Posting time, unix seconds. */
  postedAt: number;
  /** The first fill's time since it joined the market, unix seconds, or null
   *  when none. A fill by a reserved taker before that is not one. */
  firstFillAt: number | null;
  /** The first fill's borrower, lower-case, or null when not known. */
  firstFillBorrower: string | null;
  /** When it was cancelled, unix seconds, or null. */
  cancelledAt: number | null;
  /** When it expires, unix seconds, or null for none. */
  expiresAt: number | null;
  /** Made at the moment it filled (see the header). */
  madeAtFill: boolean;
  /** A signed order reserved for one wallet or a list (#4810): when it
   *  opens to everyone, unix seconds, or `Infinity` when it never does.
   *  Null for an offer open to everyone from its posting. */
  heldUntil: number | null;
  /** When its reserved takers used up a reserved order, unix seconds, so
   *  nothing of it was left to open to everyone. Null otherwise. */
  usedUpHeldAt: number | null;
}

/** Why a figure shows no number. */
export type WaitWithheldReason = 'not-enough-activity';

/** One pair's figure for one window. */
export interface WaitFigure {
  lendingAsset: string;
  collateralAsset: string;
  windowDays: WaitWindow;
  state: 'shown' | 'withheld';
  reason: WaitWithheldReason | null;
  /** Offers counted (posted in the window, after the exclusions). */
  posted: number;
  filled: number;
  cancelled: number;
  expired: number;
  open: number;
  /** Offers left out because the posting wallet took the first fill. */
  oneAddress: number;
  /** Reserved signed orders (#4810) left out because they were used up,
   *  cancelled or expired before they opened to everyone. */
  endedHeld: number;
  /** Distinct wallets among the counted offers. */
  lenders: number;
  /** Time to fill, seconds: the fastest quarter's edge, median, slowest quarter's edge. Null when withheld or none filled. */
  p25Sec: number | null;
  medianSec: number | null;
  p75Sec: number | null;
}

/** The outcome of an offer as of `asOf`. */
export function outcomeOf(o: WaitOffer, asOf: number): WaitOutcome {
  if (o.firstFillAt !== null && o.firstFillAt <= asOf) return 'filled';
  if (o.cancelledAt !== null && o.cancelledAt <= asOf) return 'cancelled';
  if (o.expiresAt !== null && o.expiresAt > 0 && o.expiresAt <= asOf) return 'expired';
  return 'open';
}

/**
 * The nearest-rank quantile of an ascending list: the smallest value with at
 * least `q` of the list at or below it. Never an interpolated figure that no
 * offer took.
 */
export function nearestRank(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.max(1, Math.ceil(q * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1]!;
}

const pairKey = (lending: string, collateral: string) => `${lending}|${collateral}`;

/**
 * Every pair's figure for one window as of `asOf`, from the offers posted in
 * any window (the ones outside this one are skipped here). Pairs with no
 * counted offer and no one-address offer get no figure.
 */
export function waitFigures(offers: readonly WaitOffer[], windowDays: WaitWindow, asOf: number): WaitFigure[] {
  const from = asOf - windowDays * DAY;
  const byPair = new Map<
    string,
    { lending: string; collateral: string; counted: WaitOffer[]; oneAddress: number; endedHeld: number }
  >();
  const bucketOf = (o: WaitOffer) => {
    const key = pairKey(o.lendingAsset, o.collateralAsset);
    let bucket = byPair.get(key);
    if (!bucket) {
      bucket = { lending: o.lendingAsset, collateral: o.collateralAsset, counted: [], oneAddress: 0, endedHeld: 0 };
      byPair.set(key, bucket);
    }
    return bucket;
  };
  const inWindow = (t: number) => t > from && t <= asOf;
  for (const raw of offers) {
    if (raw.madeAtFill) continue;
    let o = raw;
    if (raw.heldUntil !== null) {
      // A reserved order (#4810): did it end before it opened to everyone?
      const ends = [raw.usedUpHeldAt, raw.cancelledAt, raw.expiresAt].filter((t): t is number => t !== null && t > 0 && t <= asOf);
      const endedAt = ends.length ? Math.min(...ends) : null;
      if (endedAt !== null && endedAt < raw.heldUntil) {
        if (inWindow(raw.postedAt)) bucketOf(raw).endedHeld++;
        continue;
      }
      // Still reserved: not in the market yet. Otherwise it joined the
      // market when it was both posted and open to everyone: the later of
      // the two (an order posted after its open time joined when posted,
      // Codex #4884 r1), and is counted as posted then.
      if (raw.heldUntil > asOf) continue;
      o = { ...raw, postedAt: Math.max(raw.postedAt, raw.heldUntil), heldUntil: null };
    }
    if (!inWindow(o.postedAt)) continue;
    const bucket = bucketOf(o);
    const filled = outcomeOf(o, asOf) === 'filled';
    if (filled && o.firstFillBorrower !== null && o.firstFillBorrower === o.creator) {
      bucket.oneAddress++;
      continue;
    }
    bucket.counted.push(o);
  }

  const out: WaitFigure[] = [];
  for (const b of byPair.values()) {
    const counts = { filled: 0, cancelled: 0, expired: 0, open: 0 };
    const times: number[] = [];
    for (const o of b.counted) {
      const outcome = outcomeOf(o, asOf);
      counts[outcome]++;
      if (outcome === 'filled') times.push(Math.max(0, o.firstFillAt! - o.postedAt));
    }
    times.sort((x, y) => x - y);
    const posted = b.counted.length;
    const shown = posted >= MIN_POSTED;
    out.push({
      lendingAsset: b.lending,
      collateralAsset: b.collateral,
      windowDays,
      state: shown ? 'shown' : 'withheld',
      reason: shown ? null : 'not-enough-activity',
      posted,
      ...counts,
      oneAddress: b.oneAddress,
      endedHeld: b.endedHeld,
      lenders: new Set(b.counted.map((o) => o.creator)).size,
      p25Sec: shown ? nearestRank(times, 0.25) : null,
      medianSec: shown ? nearestRank(times, 0.5) : null,
      p75Sec: shown ? nearestRank(times, 0.75) : null,
    });
  }
  out.sort((a, b) => pairKey(a.lendingAsset, a.collateralAsset).localeCompare(pairKey(b.lendingAsset, b.collateralAsset)));
  return out;
}
