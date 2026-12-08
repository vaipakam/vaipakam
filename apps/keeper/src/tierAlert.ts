/**
 * apps/keeper: the confidence-tier alert (#4075), a read-only step of the
 * confidence-tier pass (`liquidityConfidence.ts`).
 *
 * The pass moves `keeperTier(asset)` on-chain by the approved rule
 * (`tierEvidence.ts`). A demotion changes the loan terms users can get, so an
 * operator is told, through the ops bot, of two things:
 *
 *   1. A change. The chain's keeperTier differs from the tier operators were
 *      last told of. It is read from the chain, so it reports what landed
 *      (whoever sent it), never what this keeper only tried to send. The first
 *      tier seen for an asset is a baseline, not a change.
 *   2. A tier out of step with its evidence for longer than the rule needs to
 *      close the gap:
 *        - down: the routes measure less than keeperTier, and the rule's step
 *          down (at once) has not landed after {@link DOWN_WAIT_SEC};
 *        - up: the routes AND the chain's own measurement both clear the next
 *          step, and keeperTier has not moved after the rule's own time at
 *          depth for that step plus {@link UP_SLACK_SEC}.
 *      The time a condition has held is counted as the rule counts time at
 *      depth (an upward gap by the rule's own count): a gap between runs
 *      longer than the rule's interval does not count. Each step is bounded
 *      by a wall-clock stop the pass gives it. Either one names what keeps the keeper from sending, when
 *      something does. It re-sends every {@link RESEND_SEC} while it holds,
 *      each direction on its own record, and one recovery message closes it
 *      (also when the gap turns the other way). A tier capped by the chain's own
 *      measurement is not out of step: the chain enforces that cap.
 *
 * A run in which no route answered, or the chain's measurement did not read
 * for the "up" question, changes no alert state: an unknown is never read as
 * agreement or as a gap. Ships disarmed behind `LIQUIDITY_TIER_ALERT_ENABLED`;
 * sends no transaction.
 */
import type { Env, KeeperD1 } from './env';
import { sendOpsAlert, type OpsAlertOutcome } from './opsAlert';
import { clearOpsAlert, getOpsAlert } from './db';
import { settleBy } from './batchRead';
import { MAX_TIER, requiredSeconds, type TierRules } from './tierEvidence';

/** A step down lands in the run that measures it; this covers a missed run
 *  or two and a slow send. */
export const DOWN_WAIT_SEC = 6 * 3600;
/** Added to the rule's own time at depth for a step up: runs that miss the
 *  interval restart the count, and the step lands a run after it qualifies. */
export const UP_SLACK_SEC = 24 * 3600;
/** How often an out-of-step alert repeats while it holds. */
export const RESEND_SEC = 24 * 3600;

/** One (chain, asset)'s alert state, as stored in `keeper_tier_alert`. */
export interface TierAlertRow {
  chain_id: number;
  asset: string;
  seen_tier: number;
  out_dir: 'down' | 'up' | null;
  out_since: number | null;
  out_tier: number | null;
  /** Unix s of the last run that saw the condition with evidence. */
  out_last: number | null;
  /** Seconds the condition has held, counting only gaps between runs no
   *  longer than the rule's interval, as the rule counts time at depth. */
  out_held: number | null;
}

/** What one run saw for an asset. */
export interface TierObservation {
  /** The chain's keeperTier now (1..3). */
  keeperTier: number;
  /** The step the routes cleared, after any outside hold; null when no route
   *  answered this run. */
  measured: number | null;
  /** The routes' own step before any outside hold; null with `measured`. */
  routeTier: number | null;
  /** The chain's own measurement (`getLiquidityTier`); null when unread. */
  chainTier: number | null;
  /** The rule's own confirmed time toward keeperTier + 1 after this run
   *  (`nextKeeperTier`'s evidence), or null when the rule is not counting
   *  toward it. An upward gap is timed by this count alone (#4075 r4), so
   *  the alert cannot run ahead of the rule it reports on. */
  upDepthSec: number | null;
}

export type OutOfStep =
  | { kind: 'none' }
  | { kind: 'unknown' }
  | { kind: 'waiting' | 'overdue'; dir: 'down' | 'up'; since: number; heldSec: number; waitSec: number };

export interface TierAlertAssessment {
  /** A tier change to report, or null. */
  change: { from: number; to: number } | null;
  outOfStep: OutOfStep;
  /** The row to store once the change (if any) is delivered. */
  row: TierAlertRow;
  /** The row to store while it is not: the change is reported again next run. */
  rowUndelivered: TierAlertRow;
}

/** The gap the rule would close, for an observation with evidence. */
function gapOf(o: TierObservation): 'down' | 'up' | 'none' | 'unknown' {
  if (o.measured === null) return 'unknown';
  if (Math.max(1, o.measured) < o.keeperTier) return 'down';
  if (o.keeperTier >= MAX_TIER) return 'none';
  if (o.measured <= o.keeperTier) return 'none';
  if (o.chainTier === null) return 'unknown';
  return o.chainTier > o.keeperTier ? 'up' : 'none';
}

/** Apply the alert rule to one asset for one run. Pure. */
export function assessTierAlert(
  prev: TierAlertRow | null,
  o: TierObservation,
  chainId: number,
  asset: string,
  nowSec: number,
  rules: TierRules,
): TierAlertAssessment {
  const change = prev !== null && prev.seen_tier !== o.keeperTier ? { from: prev.seen_tier, to: o.keeperTier } : null;

  const gap = gapOf(o);
  let outOfStep: OutOfStep;
  let out: Pick<TierAlertRow, 'out_dir' | 'out_since' | 'out_tier' | 'out_last' | 'out_held'>;
  if (gap === 'unknown') {
    outOfStep = { kind: 'unknown' };
    out = {
      out_dir: prev?.out_dir ?? null,
      out_since: prev?.out_since ?? null,
      out_tier: prev?.out_tier ?? null,
      out_last: prev?.out_last ?? null,
      out_held: prev?.out_held ?? null,
    };
  } else if (gap === 'none') {
    outOfStep = { kind: 'none' };
    out = { out_dir: null, out_since: null, out_tier: null, out_last: null, out_held: null };
  } else {
    const carry = prev !== null && prev.out_dir === gap && prev.out_tier === o.keeperTier && prev.out_since !== null;
    const since = carry ? prev.out_since! : nowSec;
    // Held time is counted as the rule counts time at depth (#4075 r3, r4).
    // Up: the rule's own count, which it ends whenever it would (a gap
    // longer than its interval, an unread chain measurement). Down: the rule
    // steps down in the run that measures it, so the same interval rule is
    // applied here to the time the gap has been seen.
    const last = carry ? (prev.out_last ?? prev.out_since!) : nowSec;
    const step = nowSec - last;
    const heldSec =
      gap === 'up'
        ? (o.upDepthSec ?? 0)
        : (carry ? (prev.out_held ?? 0) : 0) + (step >= 0 && step <= rules.intervalSec ? step : 0);
    const waitSec = gap === 'down' ? DOWN_WAIT_SEC : requiredSeconds(o.keeperTier + 1, rules) + UP_SLACK_SEC;
    outOfStep = { kind: heldSec > waitSec ? 'overdue' : 'waiting', dir: gap, since, heldSec, waitSec };
    out = { out_dir: gap, out_since: since, out_tier: o.keeperTier, out_last: nowSec, out_held: heldSec };
  }

  const base = { chain_id: chainId, asset: asset.toLowerCase(), ...out };
  return {
    change,
    outOfStep,
    row: { ...base, seen_tier: o.keeperTier },
    rowUndelivered: { ...base, seen_tier: prev?.seen_tier ?? o.keeperTier },
  };
}

// ─── Text ──────────────────────────────────────────────────────────────────

export interface AlertContext {
  chainName: string;
  chainId: number;
  asset: string;
  /** What keeps this keeper from sending a tier change, or null. */
  sendBlocker: string | null;
  /** A note when outside market data held the top step back. */
  outsideHold: string | null;
  /** The chain's `depthTieredLtvEnabled`: while off, the loan-opening cap
   *  does not consult the tier, so a tier change moves no loan terms
   *  (#4075 r5). */
  tieredTermsOn: boolean;
}

function evidenceLine(o: TierObservation, ctx: AlertContext): string {
  const routes =
    o.routeTier === null
      ? 'no sale route answered this run'
      : `the sale routes cleared tier ${o.routeTier}` +
        (o.measured !== null && o.measured !== o.routeTier ? `, held at ${o.measured} (${ctx.outsideHold ?? 'outside data'})` : '');
  const chain = o.chainTier === null ? "the chain's own measurement could not be read" : `the chain's own measurement is tier ${o.chainTier}`;
  const effective =
    o.chainTier === null ? 'unknown' : String(Math.min(o.chainTier, o.keeperTier));
  return `Evidence: ${routes}; ${chain}. Effective tier (the lower of the two on-chain): ${effective}.`;
}

export function changeText(change: { from: number; to: number }, o: TierObservation, ctx: AlertContext): string {
  const word = change.to < change.from ? 'DEMOTED' : 'promoted';
  return (
    `Confidence tier ${word} on ${ctx.chainName} (${ctx.chainId}): asset ${ctx.asset} keeperTier ${change.from} -> ${change.to}. ` +
    `${evidenceLine(o, ctx)} ` +
    effectOnNewLoans(change, o.chainTier, ctx.tieredTermsOn)
  );
}

/** What the change does to new loans' terms, stated only when it is known
 *  (#4075 r2): the effective tier is the lower of keeperTier and the chain's
 *  own measurement. Only the current measurement is known, so the message
 *  states the terms that apply now and the keeper change's own effect at
 *  that measurement, never a before-and-after of the effective tier (#4075
 *  r6: the measurement may have moved since the last alert). While
 *  depthTieredLtvEnabled is off the opening cap ignores the tier, but the
 *  liquidation threshold stamped at opening does not, so the message says
 *  which part is off (#4075 r5, r7). */
export function effectOnNewLoans(
  change: { from: number; to: number },
  chainTier: number | null,
  tieredTermsOn: boolean,
): string {
  // The opening cap's tier part is behind depthTieredLtvEnabled; the
  // liquidation threshold stamped on each new loan follows the effective
  // tier whatever the switch (#4075 r7).
  const capNote = tieredTermsOn
    ? ''
    : ' The tier-based opening cap is switched off on this chain (depthTieredLtvEnabled is off); the liquidation threshold stamped on each new loan still follows the effective tier.';
  return effectAtMeasurement(change, chainTier) + capNote;
}

function effectAtMeasurement(change: { from: number; to: number }, chainTier: number | null): string {
  if (chainTier === null) {
    return "Whether new loans' terms change is unknown: the chain's own measurement could not be read.";
  }
  const before = Math.min(chainTier, change.from);
  const after = Math.min(chainTier, change.to);
  if (before === after) {
    return (
      `Loans opened against this collateral from now get tier ${after}'s terms. At the chain's current measurement this ` +
      `keeperTier change by itself does not move the effective tier; the measurement before it is not kept, so whether new loans' terms changed is not stated.`
    );
  }
  return (
    `Loans opened against this collateral from now get tier ${after}'s terms. At the chain's current measurement this ` +
    `keeperTier change by itself moves the effective tier ${before} -> ${after}; the measurement before it is not kept.`
  );
}

export function outOfStepText(s: Extract<OutOfStep, { dir: 'down' | 'up' }>, o: TierObservation, ctx: AlertContext, nowSec: number): string {
  const hours = Math.floor(s.heldSec / 3600);
  const what =
    s.dir === 'down'
      ? `the evidence calls for a step down from keeperTier ${o.keeperTier}, and it has not landed`
      : `the evidence supports tier ${o.keeperTier + 1} and keeperTier is still ${o.keeperTier}`;
  const why = ctx.sendBlocker ? ` Not sent because ${ctx.sendBlocker}.` : ' Sends are armed; check the keeper log for this asset.';
  return (
    `Confidence tier out of step on ${ctx.chainName} (${ctx.chainId}): asset ${ctx.asset}: ${what}, for at least ${hours}h ` +
    `(longer than the ${Math.floor(s.waitSec / 3600)}h the rule needs). ${evidenceLine(o, ctx)}${why}`
  );
}

// ─── Store (keeper-private, migrations/0021) ───────────────────────────────

export async function getTierAlert(db: KeeperD1, chainId: number, asset: string): Promise<TierAlertRow | null> {
  const row = await db
    .prepare(
      `SELECT chain_id, asset, seen_tier, out_dir, out_since, out_tier, out_last, out_held
         FROM keeper_tier_alert WHERE chain_id = ?1 AND asset = ?2`,
    )
    .bind(chainId, asset.toLowerCase())
    .first<TierAlertRow>();
  return row ?? null;
}

export async function putTierAlert(db: KeeperD1, row: TierAlertRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO keeper_tier_alert (chain_id, asset, seen_tier, out_dir, out_since, out_tier, out_last, out_held)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
       ON CONFLICT(chain_id, asset) DO UPDATE SET
         seen_tier = excluded.seen_tier,
         out_dir = excluded.out_dir,
         out_since = excluded.out_since,
         out_tier = excluded.out_tier,
         out_last = excluded.out_last,
         out_held = excluded.out_held`,
    )
    .bind(row.chain_id, row.asset, row.seen_tier, row.out_dir, row.out_since, row.out_tier, row.out_last, row.out_held)
    .run();
}

// ─── Step ──────────────────────────────────────────────────────────────────

/** One alert record per direction (#4075 r3): a gap that turns from up to
 *  down is a new condition, not a repeat, so it is not held back by the
 *  other direction's resend interval. */
export const outOfStepKey = (chainId: number, asset: string, dir: 'down' | 'up'): string =>
  `tier-out-of-step:${chainId}:${asset.toLowerCase()}:${dir}`;
const recoveredKey = (chainId: number, asset: string, dir: 'down' | 'up'): string =>
  `tier-out-of-step-recovered:${chainId}:${asset.toLowerCase()}:${dir}`;
const changeKey = (chainId: number, asset: string, to: number): string => `tier-change:${chainId}:${asset.toLowerCase()}:${to}`;

/** How the step reaches its store and the ops bot. Tests pass their own. */
export interface TierAlertDeps {
  get: (chainId: number, asset: string) => Promise<TierAlertRow | null>;
  put: (row: TierAlertRow) => Promise<void>;
  /** Chain-scoped: the alert passes the epoch fence and its record carries
   *  the chain, so a Diamond change clears it (`sendOpsAlert`'s `chainId`). */
  send: (chainId: number, key: string, text: string, intervalSec: number) => Promise<OpsAlertOutcome>;
  prior: (key: string) => Promise<unknown>;
  clear: (key: string) => Promise<void>;
}

export function d1TierAlertDeps(env: Env): TierAlertDeps {
  return {
    get: (c, a) => getTierAlert(env.KEEPER_DB, c, a),
    put: (r) => putTierAlert(env.KEEPER_DB, r),
    send: (c, k, t, i) => sendOpsAlert(env, k, t, i, Math.floor(Date.now() / 1000), c),
    prior: (k) => getOpsAlert(env.KEEPER_DB, k),
    clear: (k) => clearOpsAlert(env.KEEPER_DB, k),
  };
}

class AlertDeadline extends Error {
  override name = 'AlertDeadline';
}

/** Whether the alert is armed: its own flag, read like every arming flag. */
export function tierAlertArmed(env: Pick<Env, 'LIQUIDITY_TIER_ALERT_ENABLED'>): boolean {
  return env.LIQUIDITY_TIER_ALERT_ENABLED === 'true' || env.LIQUIDITY_TIER_ALERT_ENABLED === '1';
}

/** Only a post that reached the ops chat counts. An unconfigured channel
 *  keeps a change pending, so it is told once the channel is set. */
const delivered = (o: OpsAlertOutcome): boolean => o === 'sent';

/** Run the alert step for one asset. Returns a short note for the pass's log
 *  line. Never throws: the pass still has its own work to do. */
export async function runTierAlert(
  deps: TierAlertDeps,
  o: TierObservation,
  ctx: AlertContext,
  nowSec: number,
  rules: TierRules,
  /** Wall-clock ms by which every store call and post must have settled
   *  (#4075 r4); one still in flight then ends the step, state unchanged. */
  stopAtMs: number = Number.POSITIVE_INFINITY,
): Promise<string> {
  const within = <T>(work: Promise<T>): Promise<T> =>
    settleBy(work, stopAtMs, () => {
      throw new AlertDeadline();
    });
  const d: TierAlertDeps = {
    get: (c, a) => within(deps.get(c, a)),
    put: (r) => within(deps.put(r)),
    send: (c, k, t, i) => within(deps.send(c, k, t, i)),
    prior: (k) => within(deps.prior(k)),
    clear: (k) => within(deps.clear(k)),
  };
  try {
    const prev = await d.get(ctx.chainId, ctx.asset);
    const a = assessTierAlert(prev, o, ctx.chainId, ctx.asset, nowSec, rules);
    const notes: string[] = [];

    let row = a.row;
    if (a.change !== null) {
      const key = changeKey(ctx.chainId, ctx.asset, a.change.to);
      const outcome = await d.send(ctx.chainId, key, changeText(a.change, o, ctx), 0);
      // A change is told once: its de-duplication record is not kept.
      if (delivered(outcome)) await d.clear(key);
      notes.push(`change ${a.change.from}->${a.change.to} ${outcome}`);
      if (!delivered(outcome)) row = a.rowUndelivered;
    }

    const s = a.outOfStep;
    if (s.kind === 'overdue') {
      const key = outOfStepKey(ctx.chainId, ctx.asset, s.dir);
      notes.push(`out of step ${s.dir} ${await d.send(ctx.chainId, key, outOfStepText(s, o, ctx, nowSec), RESEND_SEC)}`);
    } else if (s.kind === 'waiting') {
      notes.push(`out of step ${s.dir} for ${s.heldSec}s of ${s.waitSec}s`);
    } else if (s.kind === 'unknown') {
      notes.push('out-of-step state unchanged (evidence unknown)');
    }
    // An alert open for a direction that no longer holds is closed by one
    // message: the gap is gone, or it now runs the other way.
    if (s.kind !== 'unknown') {
      for (const dir of ['down', 'up'] as const) {
        if ((s.kind === 'overdue' || s.kind === 'waiting') && s.dir === dir) continue;
        const openKey = outOfStepKey(ctx.chainId, ctx.asset, dir);
        if ((await d.prior(openKey)) === null) continue;
        const now =
          s.kind === 'none'
            ? `matches its evidence again: keeperTier ${o.keeperTier}`
            : `is no longer out of step ${dir === 'up' ? 'upward' : 'downward'}; it is now out of step the other way, at keeperTier ${o.keeperTier}`;
        const outcome = await d.send(
          ctx.chainId,
          recoveredKey(ctx.chainId, ctx.asset, dir),
          `Recovered: the confidence tier on ${ctx.chainName} (${ctx.chainId}) for asset ${ctx.asset} ${now}. ${evidenceLine(o, ctx)}`,
          0,
        );
        if (delivered(outcome)) {
          await d.clear(openKey);
          await d.clear(recoveredKey(ctx.chainId, ctx.asset, dir));
        }
        notes.push(`recovered ${dir} ${outcome}`);
      }
    }

    await d.put(row);
    return notes.length > 0 ? `alert: ${notes.join(', ')}` : 'alert: nothing to tell';
  } catch (err) {
    if (err instanceof AlertDeadline) return 'alert step stopped at its deadline, state unchanged';
    return `alert step failed, state unchanged: ${err instanceof Error ? err.name : 'error'}`;
  }
}
