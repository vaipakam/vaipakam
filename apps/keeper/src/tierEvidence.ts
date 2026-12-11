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
 *   1. Readings (PRC-528). Each asset the pass covers gets one reading each
 *      hour, at a minute drawn at random when the hour is first seen, so the
 *      time cannot be foretold inside the hour. {@link readingDue}.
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
  };
}

/**
 * Whether this run records a reading of the asset: none recorded yet this
 * hour, and the hour has reached its drawn minute. `drawMinute` is asked once
 * per (asset, hour) by the caller, which keeps the draw; it is never past
 * minute 49, so a run that misses the drawn minute still has time in the hour.
 */
export function readingDue(view: Pick<ConfidenceView, 'lastReadingAt'>, nowSec: number, drawnMinute: number): boolean {
  const hour = Math.floor(nowSec / 3600);
  if (view.lastReadingAt !== 0 && Math.floor(view.lastReadingAt / 3600) >= hour) return false;
  return Math.floor((nowSec % 3600) / 60) >= drawnMinute;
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
