/**
 * tierEvidence.ts — what the keeper does about an asset's confidence tier
 * now that the tier is earned on the chain (#4083,
 * docs/DesignsAndPlans/OnChainConfidenceTierDesign.md, PRC-521..548).
 *
 * The chain keeps the tier: readings anyone may record, hourly verdicts,
 * steps anyone may call, lapse, loss and the proven tier all live in
 * `ConfidenceTierFacet`. The keeper's pass (`liquidityConfidence.ts`) has no
 * power a stranger lacks, except the hold, which only takes away:
 *
 *   1. Readings (PRC-528, PRC-545, PRM-116). Each asset the pass covers
 *      gets two readings each hour, at minutes drawn at random when the hour
 *      is first seen, so their times cannot be foretold inside the hour. The
 *      second waits until the first has landed and the confirmation gap has
 *      passed since it, because an hour fails or clears a step only from two
 *      keeper readings at least five minutes apart. {@link readingStep}.
 *   2. Steps (PRC-521). A step the chain says is due is called.
 *      {@link stepDue}.
 *   3. The hold (PRC-547). The platform's own sale routes are asked for a
 *      sale of each tier's test size ({@link measuredStep}). Where they clear
 *      less than the tier the asset reads as, or an outside source that is
 *      switched on answers clearly against the asset at the top, the asset is
 *      held at what they clear, with that reason. A hold lapses on chain after
 *      the confidence age, so it is renewed while the evidence stands and
 *      released when it no longer does. {@link holdDecision}. A run in which
 *      no route answers holds nothing and releases nothing.
 */

/** `LibVaipakam.MAX_LIQUIDITY_TIER`. */
export const MAX_TIER = 3;

/** `ConfidenceTierFacet.HoldReason`. */
export const HOLD_NONE = 0;
export const HOLD_SALE_ROUTE_SHORT = 1;
export const HOLD_OUTSIDE_SOURCE = 2;

/** A hold is renewed once less than this is left of it. */
export const HOLD_RENEW_BEFORE_SEC = 30 * 60;

/** The highest test size that cleared `slippageBps`, given each size's best
 *  slippage across routes (`-1n` = no route answered at that size): 0 when the
 *  floor size does not clear, else 1..3. */
export function measuredStep(best: readonly bigint[], slippageBps: bigint): number {
  const clears = (i: number) => best[i] !== undefined && best[i] !== -1n && best[i] <= slippageBps;
  if (!clears(0)) return 0;
  if (clears(3)) return 3;
  if (clears(2)) return 2;
  return 1;
}

/** `ConfidenceTierFacet.getConfidenceTier`, as the pass reads it. */
export interface ConfidenceView {
  readonly held: number;
  readonly readsAs: number;
  readonly cap: number;
  readonly proven: number;
  readonly lapsed: boolean;
  readonly failingHours: number;
  readonly lowered: boolean;
  readonly loweredTo: number;
  readonly holdInForce: boolean;
  readonly holdTier: number;
  readonly holdReason: number;
  readonly holdUntil: number;
  readonly lastReadingAt: number;
  readonly counted: number;
  readonly needed: number;
  /** PRC-527: when the held step lapsed, while `lapsed`; else when it lapses
   *  unless an ended hour clears it first (0 = no step held). Hours with no
   *  verdict, refused hours, and hours that clear a lapsed step toward its
   *  restore do not move it. */
  readonly heldLapseAt: number;
}

/** Decode the view's tuple (viem returns a struct as an object). */
export function toConfidenceView(r: Record<string, unknown>): ConfidenceView {
  const n = (k: string) => Number(r[k] as bigint | number);
  return {
    held: n('held'),
    readsAs: n('readsAs'),
    cap: n('cap'),
    proven: n('proven'),
    lapsed: Boolean(r.lapsed),
    failingHours: n('failingHours'),
    lowered: Boolean(r.lowered),
    loweredTo: n('loweredTo'),
    holdInForce: Boolean(r.holdInForce),
    holdTier: n('holdTier'),
    holdReason: n('holdReason'),
    holdUntil: n('holdUntil'),
    lastReadingAt: n('lastReadingAt'),
    counted: n('counted'),
    needed: n('needed'),
    heldLapseAt: n('heldLapseAt'),
  };
}

/** PRM-116: an hour fails or clears a step only from two keeper readings at
 *  least this far apart (`LibConfidenceTier.CONFIRMATION_GAP_SEC`). */
export const CONFIRMATION_GAP_SEC = 5 * 60;
/** The second reading of an hour goes this long after the first landed: the
 *  gap, plus a minute for the time a reading takes to land. */
export const READING_GAP_SEC = CONFIRMATION_GAP_SEC + 60;
/** A reading landed when the chain's last reading time is no more than this
 *  before its send (a block's time can trail the keeper's clock). */
export const READING_LANDED_SLACK_SEC = 30;
/** How long a sent reading that has not landed holds the next one back: the
 *  private nonce window, inside which a private send may still land. After
 *  it the send counts as lost and may be sent again. */
export const READING_PENDING_SEC = 7 * 60;

/** The hour's two reading minutes: the first in 0..37, the second at least
 *  seven minutes after it and never past minute 49, so a run that misses a
 *  drawn minute still has time in the hour. */
export interface ReadingDraw {
  readonly first: number;
  readonly second: number;
}

/** Draw an hour's reading minutes from `random` (two draws). */
export function drawReadingMinutes(random: () => number): ReadingDraw {
  const first = Math.min(37, Math.floor(random() * 38));
  const lo = first + 7;
  const second = Math.min(49, lo + Math.floor(random() * (50 - lo)));
  return { first, second };
}

/** What this process sent for an (asset, hour), in seconds; null = none. */
export interface ReadingSends {
  /** The last reading sent, first or second. */
  readonly lastSentSec: number | null;
  /** The last reading sent as the hour's second. */
  readonly secondSentSec: number | null;
}

export const NO_READING_SENDS: ReadingSends = { lastSentSec: null, secondSentSec: null };

/**
 * Which reading, if any, this run records: `first` when the keeper has
 * recorded none this hour and the hour has reached its first drawn minute;
 * `second` when the first has landed, the hour has reached its second drawn
 * minute, the gap has passed since the last reading landed, and no second
 * reading has landed yet. Nothing while a reading this process sent has not
 * landed and may still land. `lastReadingAt` is the keeper's last reading
 * time on chain (a stranger's reading does not move it); a refused keeper
 * reading moves it too and counts as the hour's reading here.
 */
export function readingStep(
  lastReadingAt: number,
  nowSec: number,
  draw: ReadingDraw,
  sends: ReadingSends,
): 'first' | 'second' | null {
  const hour = Math.floor(nowSec / 3600);
  const landed = (sentSec: number | null) => sentSec !== null && lastReadingAt + READING_LANDED_SLACK_SEC >= sentSec;
  if (sends.lastSentSec !== null && !landed(sends.lastSentSec) && nowSec - sends.lastSentSec < READING_PENDING_SEC) {
    return null;
  }
  const minute = Math.floor((nowSec % 3600) / 60);
  const readThisHour = lastReadingAt !== 0 && Math.floor(lastReadingAt / 3600) >= hour;
  if (!readThisHour) return minute >= draw.first ? 'first' : null;
  if (landed(sends.secondSentSec)) return null;
  if (minute < draw.second || nowSec - lastReadingAt < READING_GAP_SEC) return null;
  return 'second';
}

/**
 * Whether `hour` gave no verdict on the held step `held` (PRC-554): the
 * keeper's readings neither cleared it nor failed it, because the hour had no
 * verdict at all (no keeper reading landed, or every one was refused) or
 * because its readings did not settle that step (a size left undecided, or
 * readings too close together to pair). `held` 0 has no step to judge.
 */
export function hourSaysNothing(
  held: number,
  hour: { readonly hasVerdict: boolean; readonly verdict: number; readonly failsDownTo: number },
): boolean {
  if (held <= 0) return false;
  if (!hour.hasVerdict) return true;
  return hour.verdict < held && hour.failsDownTo >= held;
}

/** Whether the chain says a step (or the top's proof) is due: the hours are
 *  counted, the held step reads, no hour is failing and no lowering caps the
 *  next step. */
export function stepDue(view: ConfidenceView): boolean {
  if (view.needed === 0 || view.counted < view.needed) return false;
  if (view.lapsed || view.failingHours !== 0) return false;
  if (view.held >= MAX_TIER && view.proven >= MAX_TIER) return false;
  if (view.lowered && view.held < MAX_TIER && view.held + 1 > view.loweredTo) return false;
  return true;
}

/** What the hold should be after this run: `null` = leave it as it is. */
export interface HoldTarget {
  readonly tier: number;
  readonly reason: number;
  readonly why: string;
}

/**
 * The hold the evidence asks for. `routeTier` is what the sale routes clear
 * (null = no route answered: no evidence, nothing changes); `outsideHolds` is
 * whether an outside source holds the top back. Holding at or above what the
 * asset reads as takes nothing away, so it is not sent; a hold no longer
 * asked for is released; one still asked for is renewed shortly before it
 * lapses.
 */
export function holdDecision(
  view: ConfidenceView,
  routeTier: number | null,
  outsideHolds: boolean,
  nowSec: number,
): HoldTarget | null {
  if (routeTier === null) return null;
  // The readsAs figure without the hold: the hold never raises anything, so
  // the evidence is compared with what the asset would read without it.
  const reads = view.readsAs;
  let want = routeTier;
  let reason = HOLD_SALE_ROUTE_SHORT;
  if (outsideHolds && reads >= MAX_TIER && want >= MAX_TIER) {
    want = MAX_TIER - 1;
    reason = HOLD_OUTSIDE_SOURCE;
  }
  if (want < reads) {
    const same = view.holdInForce && view.holdTier === want && view.holdReason === reason;
    if (same && view.holdUntil - nowSec > HOLD_RENEW_BEFORE_SEC) return null;
    return {
      tier: want,
      reason,
      why: same ? 'renew' : `routes clear ${routeTier}, reads ${reads}${reason === HOLD_OUTSIDE_SOURCE ? ' (outside source)' : ''}`,
    };
  }
  if (view.holdInForce) return { tier: 0, reason: HOLD_NONE, why: `routes clear ${routeTier} again` };
  return null;
}
