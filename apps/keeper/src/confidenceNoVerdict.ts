/**
 * apps/keeper — the ops alert for hours with no verdict on a held confidence
 * step (#4450, PRC-554).
 *
 * A held confidence step reads only while an ended hour has cleared it within
 * the confidence age (HR-1, PRC-527): hours with no verdict, and refused
 * hours, do not keep it, so a run of them lapses the step. When, for as many
 * hours in a row as a loss
 * needs (PRM-104, `getConfidenceTierConfig().lossHours`), the keeper's
 * readings neither cleared nor failed the held step, the operator is told:
 * the readings were refused (a pool off the band), none landed, or a size
 * that decides the step was left undecided (PRC-553) or the readings were too
 * close together to pair (PRM-116). The alert says when the step lapses
 * unless an hour clears it, or when it lapsed (`heldLapseAt`, `lapsed`). The step itself is not
 * touched; the chain decides lapse and loss on its own.
 *
 * Read-only, behind `CONFIDENCE_NO_VERDICT_ALERT_ENABLED` (shipped off). The
 * alert repeats once a day while the run lasts, and a recovery is posted once
 * when an hour with a verdict on the held step (or no held step) ends it.
 */

import { settleBy } from './batchRead';
import { hourSaysNothing } from './tierEvidence';
import type { OpsAlertOutcome } from './opsAlert';

/** `ConfidenceTierFacet.getConfidenceHour`, as this alert reads it. */
export interface ConfidenceHour {
  readonly hasVerdict: boolean;
  readonly counts: boolean;
  readonly verdict: number;
  readonly failsDownTo: number;
  readonly refused: boolean;
}

/** Decode `getConfidenceHour`'s tuple. */
export function toConfidenceHour(r: readonly unknown[]): ConfidenceHour {
  return {
    hasVerdict: Boolean(r[0]),
    counts: Boolean(r[1]),
    verdict: Number(r[2] as number | bigint),
    failsDownTo: Number(r[3] as number | bigint),
    refused: Boolean(r[4]),
  };
}

/** The alert repeats this often while the run lasts. */
export const NO_VERDICT_REPEAT_SEC = 24 * 3600;

/** What the alert reads and writes. Tests pass their own. */
export interface NoVerdictDeps {
  readHour(hour: number): Promise<ConfidenceHour>;
  /** Whether the alert for `key` is open (sent and not resolved). */
  isOpen(key: string): Promise<boolean>;
  send(key: string, text: string, minIntervalSec: number): Promise<OpsAlertOutcome>;
  resolve(key: string): Promise<void>;
}

export interface NoVerdictContext {
  readonly chainName: string;
  readonly chainId: number;
  readonly asset: string;
  /** The step the asset holds now (0 = none). */
  readonly held: number;
  /** PRM-104: the hours in a row a loss needs. */
  readonly lossHours: number;
  /** PRC-527: when the held step lapsed, while `lapsed`; else when it lapses
   *  unless an ended hour clears it first (`getConfidenceTier().heldLapseAt`;
   *  0 = no step held). */
  readonly heldLapseAt: number;
  /** PRC-527: whether the held step has lapsed, as the chain settles it
   *  (`getConfidenceTier().lapsed`). */
  readonly lapsed: boolean;
  readonly nowSec: number;
}

/** Where the held step stands on its lapse, as the alert states it (HR-1). */
export function lapseLine(c: Pick<NoVerdictContext, 'lapsed' | 'heldLapseAt' | 'lossHours' | 'nowSec'>): string {
  const at = new Date(c.heldLapseAt * 1000).toISOString().replace('.000Z', 'Z');
  // Past its time since the chain was read: lapsed too.
  return c.lapsed || c.heldLapseAt < c.nowSec
    ? `it lapsed at ${at} and does not read now; it reads again only after ${c.lossHours} ended hours in a row clear it.`
    : `it lapses at ${at} unless an ended hour clears it first.`;
}

/** The alert's key for an asset on a chain. */
export function noVerdictKey(chainId: number, asset: string): string {
  return `confidence-no-verdict:${chainId}:${asset.toLowerCase()}`;
}

/** Why one hour said nothing on the held step, in a few words. */
export function hourReason(h: ConfidenceHour): string {
  if (!h.hasVerdict) return h.refused ? 'refused' : 'no keeper reading landed';
  return 'not settled (a deciding size undecided, or readings not paired)';
}

/**
 * The run of hours with no verdict on `held`, from the last ended hour back,
 * read at most `lossHours` deep: each hour's reason, most recent first. Stops
 * at the first hour that said something.
 */
export async function noVerdictRun(
  deps: Pick<NoVerdictDeps, 'readHour'>,
  held: number,
  lossHours: number,
  nowSec: number,
): Promise<{ hour: number; reason: string }[]> {
  const run: { hour: number; reason: string }[] = [];
  const last = Math.floor(nowSec / 3600) - 1;
  for (let i = 0; i < lossHours; i += 1) {
    const hour = last - i;
    // eslint-disable-next-line no-await-in-loop
    const h = await deps.readHour(hour);
    if (!hourSaysNothing(held, h)) break;
    run.push({ hour, reason: hourReason(h) });
  }
  return run;
}

/**
 * Assess one asset: alert when the run of hours with no verdict on its held
 * step reaches `lossHours`, post a recovery once when an open alert's run has
 * ended, otherwise nothing. Returns what it did, for the pass's log, and
 * whether the hour is settled (false when a read or post failed, a recovery
 * was not delivered, or the deadline cut it, so the next run tries again).
 * Never throws.
 */
export async function runNoVerdictAlert(
  rawDeps: NoVerdictDeps,
  ctx: NoVerdictContext,
  /** Wall-clock ms by which every read, store call and post must have
   *  settled; one still in flight then ends the assessment unsettled, so the
   *  next run tries again and the pass's next tick is not held up. */
  stopAtMs: number = Number.POSITIVE_INFINITY,
): Promise<{ note: string; settled: boolean }> {
  const within = <T>(work: Promise<T>): Promise<T> =>
    settleBy(work, stopAtMs, () => {
      throw new NoVerdictDeadline();
    });
  const deps: NoVerdictDeps = {
    readHour: (h) => within(rawDeps.readHour(h)),
    isOpen: (k) => within(rawDeps.isOpen(k)),
    send: (k, t, i) => within(rawDeps.send(k, t, i)),
    resolve: (k) => within(rawDeps.resolve(k)),
  };
  try {
    return await assessNoVerdict(deps, ctx);
  } catch (err) {
    if (err instanceof NoVerdictDeadline) return { note: 'no-verdict alert: stopped at its deadline; next run', settled: false };
    return { note: `no-verdict alert: failed (${err instanceof Error ? err.name : 'error'}); next run`, settled: false };
  }
}

class NoVerdictDeadline extends Error {
  override name = 'NoVerdictDeadline';
}

async function assessNoVerdict(deps: NoVerdictDeps, ctx: NoVerdictContext): Promise<{ note: string; settled: boolean }> {
  const key = noVerdictKey(ctx.chainId, ctx.asset);
  const where = `${ctx.chainName}(${ctx.chainId}) asset ${ctx.asset.toLowerCase()}`;
  if (ctx.lossHours <= 0) return { note: 'no-verdict alert: the loss needs no hours on this chain; nothing to judge', settled: true };
  let run: { hour: number; reason: string }[] = [];
  let open: boolean;
  try {
    open = await deps.isOpen(key);
    if (ctx.held > 0) run = await noVerdictRun(deps, ctx.held, ctx.lossHours, ctx.nowSec);
  } catch (err) {
    if (err instanceof NoVerdictDeadline) throw err;
    return { note: 'no-verdict alert: the hours or the alert record could not be read; next run', settled: false };
  }
  if (run.length >= ctx.lossHours) {
    const hours = run.map((r) => `hour ${r.hour} ${r.reason}`).join('; ');
    const text =
      `Confidence readings gave no verdict on ${where}'s held step ${ctx.held} for ${run.length} ` +
      `hour(s) in a row, as many as a loss needs (${ctx.lossHours}): ${hours}. Such hours do not keep ` +
      `the step: ${lapseLine(ctx)} Check the keeper's readings of this ` +
      `asset and its pools.`;
    const outcome = await deps.send(key, text, NO_VERDICT_REPEAT_SEC);
    return { note: `no-verdict alert: ${run.length} hour(s) with no verdict on step ${ctx.held}; ${outcome}`, settled: outcome !== 'failed' };
  }
  if (!open) {
    return { note: `no-verdict alert: ${run.length} of ${ctx.lossHours} hour(s) with no verdict`, settled: true };
  }
  const why = ctx.held > 0 ? `the last ended hour gave a verdict on held step ${ctx.held}` : 'it holds no step now';
  const outcome = await deps.send(`${key}:ended`, `Confidence readings on ${where}: the hours with no verdict have ended (${why}).`, 0);
  // Only a recovery that reached the ops chat closes the open alert: an
  // unconfigured channel or a fenced post leaves it open, so the recovery is
  // told once the post can go (as `runTierAlert` does).
  if (outcome !== 'sent') return { note: `no-verdict alert: the recovery was not delivered (${outcome}); next run`, settled: false };
  await deps.resolve(key);
  await deps.resolve(`${key}:ended`);
  return { note: `no-verdict alert: ended (${why}); ${outcome}`, settled: true };
}
