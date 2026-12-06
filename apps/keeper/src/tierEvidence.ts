/**
 * tierEvidence.ts — the published rule for an asset's confidence tier
 * (`keeperTier`), as one pure step function, and its keeper-private store.
 *
 * Owner decision 2026-11-29 (approved draft 2, with security's additions):
 * the platform's own sale-route evidence decides every tier. Outside data is
 * optional and can only hold a tier back (`outsideTierSources.ts`).
 *
 *   1. Evidence. A run asks every enabled sale route for a sale of each tier's
 *      test size; the measured step is the highest size that clears the
 *      slippage limit on at least one route. A run in which no route answers
 *      is no evidence and changes nothing (the pass writes no row).
 *   2. Run times are not predictable inside the published cadence (the pass
 *      starts each run at a random point, `liquidityConfidence.ts`).
 *   3. A step up comes one at a time, after renewals have confirmed that
 *      step's depth for the whole time at depth: {@link TierRules.stepSec}
 *      for a step below the top, {@link TierRules.topStepSec} for the step to
 *      the top. A run confirms a step only when the routes clear it AND the
 *      chain's own measurement of the same sizes (`getLiquidityTier`) does
 *      too; at the top step that is the agreement check, and below it rule 5.
 *      A run with evidence that does not confirm the step ends the count.
 *      Time across a gap longer than {@link TierRules.intervalSec} between
 *      runs with evidence does not count, and a missing run does not by
 *      itself end the count.
 *   4. A step down is at once, by any number of steps, when a run with
 *      evidence measures less (floored at 1: `setKeeperTier` takes 1..3).
 *   5. Never above the tier the chain itself measures: the chain enforces it
 *      (`effectiveTier = min(getLiquidityTier, keeperTier)`) and the keeper
 *      never steps up past it. There is no governance lowering on chain
 *      today; when one exists, the keeper reads it here as a second ceiling.
 *
 * The thirty days before the top tier counts toward the exposure limit (the
 * proven tier) is the contract's rule, not this one.
 */
import type { KeeperD1 } from './env';

/** `LibVaipakam.MAX_LIQUIDITY_TIER`. */
export const MAX_TIER = 3;

/** The rule's times, in seconds. */
export interface TierRules {
  /** Time at depth before a step below the top tier. */
  readonly stepSec: number;
  /** Time at depth before the step to the top tier. */
  readonly topStepSec: number;
  /** The longest gap between runs with evidence that still counts. */
  readonly intervalSec: number;
}

/** One (chain, asset)'s evidence, as stored in `keeper_tier_evidence`. */
export interface TierEvidenceRow {
  chain_id: number;
  /** Lowercased 0x address. */
  asset: string;
  /** 0..3: the step the last run with evidence measured. */
  measured_tier: number;
  /** 1..3: the chain's keeperTier as this row last saw it. */
  keeper_tier: number;
  /** The step the count is for, or null when no count runs. */
  toward_tier: number | null;
  /** Confirmed time toward `toward_tier`. */
  depth_seconds: number;
  confirming_runs: number;
  count_started_ts: number | null;
  last_evidence_ts: number;
}

/** What one run with evidence saw for an asset. */
export interface RunEvidence {
  /** 0..3: the step the routes cleared, after any outside hold. */
  readonly measured: number;
  /** The chain's own measurement (`getLiquidityTier`), or null if unread. */
  readonly chainTier: number | null;
}

export interface TierDecision {
  /** The keeperTier to send, or null for no change. */
  target: number | null;
  /** The row once `target` is on chain (with no target, the row to keep). */
  row: TierEvidenceRow;
  /** The row to keep while `target` is not on chain: a send refused, failed
   *  or not attempted. It keeps the evidence that qualified a step up, so the
   *  next run sends it again instead of opening a new count. */
  held: TierEvidenceRow;
  /** One plain line: what the run measured and what follows from it. */
  note: string;
}

/** The time at depth a step to `toward` needs. */
export function requiredSeconds(toward: number, rules: TierRules): number {
  return toward >= MAX_TIER ? rules.topStepSec : rules.stepSec;
}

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

/**
 * Apply the rule to one asset for one run with evidence. Pure.
 *
 * @param recorded    the stored row, or null for an asset not seen before
 * @param keeperTier  the chain's keeperTier now (1..3)
 */
export function nextKeeperTier(
  recorded: TierEvidenceRow | null,
  ev: RunEvidence,
  keeperTier: number,
  chainId: number,
  asset: string,
  nowSec: number,
  rules: TierRules,
): TierDecision {
  const base: TierEvidenceRow = {
    chain_id: chainId,
    asset: asset.toLowerCase(),
    measured_tier: ev.measured,
    keeper_tier: keeperTier,
    toward_tier: null,
    depth_seconds: 0,
    confirming_runs: 0,
    count_started_ts: null,
    last_evidence_ts: nowSec,
  };

  // Rule 4: a step down at once, by any number of steps.
  if (ev.measured < keeperTier) {
    const target = Math.max(1, ev.measured);
    const note = `measured ${ev.measured}, below keeperTier ${keeperTier}: step down`;
    if (target === keeperTier) return { target: null, row: base, held: base, note: `${note} floored at 1` };
    return { target, row: { ...base, keeper_tier: target }, held: base, note };
  }
  if (keeperTier >= MAX_TIER) {
    return { target: null, row: base, held: base, note: `measured ${ev.measured}, at the top tier` };
  }

  // Rule 3: count confirmed time toward the next step only.
  const toward = keeperTier + 1;
  if (ev.measured < toward) {
    return { target: null, row: base, held: base, note: `measured ${ev.measured}, no evidence for tier ${toward}` };
  }
  if (ev.chainTier === null || ev.chainTier < toward) {
    const chain = ev.chainTier === null ? 'could not be read' : `measures ${ev.chainTier}`;
    return {
      target: null,
      row: base,
      held: base,
      note: `routes clear tier ${toward} but the chain's own measurement ${chain}: no step up, count ended`,
    };
  }

  // A count carries over only for the same keeperTier and the same step.
  const carry =
    recorded !== null &&
    recorded.keeper_tier === keeperTier &&
    recorded.toward_tier === toward &&
    recorded.count_started_ts !== null;
  const gap = carry ? nowSec - recorded.last_evidence_ts : 0;
  const counted = carry && gap >= 0 && gap <= rules.intervalSec ? gap : 0;
  const evidence: TierEvidenceRow = {
    ...base,
    toward_tier: toward,
    depth_seconds: (carry ? recorded.depth_seconds : 0) + counted,
    confirming_runs: (carry ? recorded.confirming_runs : 0) + 1,
    count_started_ts: carry ? recorded.count_started_ts : nowSec,
  };
  const need = requiredSeconds(toward, rules);
  const gapNote = carry && counted === 0 && gap > 0 ? `; a gap of ${gap}s did not count` : '';
  if (evidence.depth_seconds >= need) {
    return {
      target: toward,
      row: { ...base, keeper_tier: toward },
      held: evidence,
      note: `tier ${toward} confirmed for ${evidence.depth_seconds}s of ${need}s over ${evidence.confirming_runs} runs: step up${gapNote}`,
    };
  }
  return {
    target: null,
    row: evidence,
    held: evidence,
    note: `tier ${toward} confirmed for ${evidence.depth_seconds}s of ${need}s over ${evidence.confirming_runs} runs${gapNote}`,
  };
}

// ─── Store (keeper-private, migrations/0013) ───────────────────────────────

/** The stored evidence for (chain, asset), or null if unseen. */
export async function getTierEvidence(db: KeeperD1, chainId: number, asset: string): Promise<TierEvidenceRow | null> {
  const row = await db
    .prepare(
      `SELECT chain_id, asset, measured_tier, keeper_tier, toward_tier, depth_seconds, confirming_runs,
              count_started_ts, last_evidence_ts
         FROM keeper_tier_evidence WHERE chain_id = ?1 AND asset = ?2`,
    )
    .bind(chainId, asset.toLowerCase())
    .first<TierEvidenceRow>();
  return row ?? null;
}

/** Write the evidence row. */
export async function putTierEvidence(db: KeeperD1, row: TierEvidenceRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO keeper_tier_evidence
         (chain_id, asset, measured_tier, keeper_tier, toward_tier, depth_seconds, confirming_runs,
          count_started_ts, last_evidence_ts)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
       ON CONFLICT(chain_id, asset) DO UPDATE SET
         measured_tier = excluded.measured_tier,
         keeper_tier = excluded.keeper_tier,
         toward_tier = excluded.toward_tier,
         depth_seconds = excluded.depth_seconds,
         confirming_runs = excluded.confirming_runs,
         count_started_ts = excluded.count_started_ts,
         last_evidence_ts = excluded.last_evidence_ts`,
    )
    .bind(
      row.chain_id,
      row.asset.toLowerCase(),
      row.measured_tier,
      row.keeper_tier,
      row.toward_tier,
      row.depth_seconds,
      row.confirming_runs,
      row.count_started_ts,
      row.last_evidence_ts,
    )
    .run();
}
