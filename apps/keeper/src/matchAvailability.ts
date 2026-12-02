/**
 * apps/keeper — the internal match availability record (#4142).
 *
 * While a loan can be liquidated and its LTV is below its liquidation
 * threshold plus the priority window (`LibInternalMatchPriority.window`), the
 * outside liquidation routes refuse it (`InternalMatchOnlyBand`) and only an
 * internal match may close it. This module measures, per network, how often a
 * match was there to be had while a loan sat in that window, how often one was
 * made and by whom, and how long a match stayed available. It is READ-ONLY: it
 * previews, it never sends.
 *
 * WHERE IT RUNS. As the liquidator's last phase, after every network's
 * liquidation submits (the same rule that keeps the HF-band inbox off the
 * liquidation path), behind its own sub-step flag `MATCH_AVAILABILITY_ENABLED`.
 * It reads at the block the liquidator's scan was pinned to, so it sees each
 * loan as the scan did, BEFORE any liquidation or match this run sent: a loan
 * the keeper matches in this run is still recorded as available in this run's
 * look, and its episode ends as matched on the next look.
 *
 * WHAT A LOOK IS. For every loan the scan found liquidatable, and every loan
 * with an episode still open, one batched read of `getLoanDetails`,
 * `calculateLTV` and `calculateHealthFactor`, and the switch and window from
 * `getInternalMatchConfigBundle`. A loan in the window is then asked
 * `previewMatchLiquidation` (the simulation the liquidator itself uses before
 * an internal match): a match, no match, or no answer. No answer is counted as
 * an unread look, never as "no match", so a thin record shows as thin.
 *
 * HOW AN EPISODE ENDS (the first look that finds the loan out of the window):
 *   - not Active any more: `closed`, and the closing route is then read from
 *     the event log: the `LoanStatusChanged` edge that took the loan out of
 *     Active, and the route event naming the loan in that same transaction
 *     (else the status it closed to). A partial match or partial liquidation
 *     leaves the loan Active, so it is never taken for the close. A close to
 *     `InternalMatched` makes it `matched`, by the platform's keeper (this
 *     keeper's own address) or by an outside matcher;
 *   - Active with a health factor of 1 or more: `cured`;
 *   - still liquidatable at or past the window's ceiling: `left_upward`, the
 *     outside routes open, and the route that then closes it is read from the
 *     event log too;
 *   - the switch went off: `switch_off`.
 * A route not found within seven days of the end is recorded `unresolved`.
 *
 * WHAT IT DOES NOT KNOW, and the weekly report says so: every time is the
 * time of a look (about one a minute), so a duration is known only to within
 * a look; a loan in the window between two looks and gone by the next is
 * never seen; and a look past the run's deadline or preview budget is unread.
 */

import type { Abi, Address, PublicClient } from 'viem';
import { ConfigFacetABI, LoanFacetABI, RiskFacetABI } from '@vaipakam/contracts/abis';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { batchedRead, type ReadClient } from './batchRead';
import type { EventLedger, LedgerRow } from './eventLedger';
import { HF_LIQUIDATION_THRESHOLD } from './hfLine';
import { previewMatchLiquidation, type MatchPreview } from './matchLiquidation';

const CONFIG_ABI: Abi = ConfigFacetABI as Abi;
const LOAN_ABI: Abi = LoanFacetABI as Abi;
const RISK_ABI: Abi = RiskFacetABI as Abi;

/** The most loans one look reads per network (open episodes first, then the
 *  liquidatable loans, lowest health factor first). */
export const MAX_LOOK_LOANS = 100;
/** The part of {@link MAX_LOOK_LOANS} kept for loans with no open episode
 *  while open episodes would fill it, so a newly liquidatable loan is still
 *  seen. Either side's unused room goes to the other. */
export const NEW_LOOK_ROOM = MAX_LOOK_LOANS / 2;
/** How long a loan's last look is kept once nothing looks at it. */
const LOOK_RECORD_SEC = 7 * 86_400;
/** The most match previews one look runs per network. */
export const MAX_PREVIEWS = 20;
/** The most episodes whose closing route one run looks for per network. */
export const MAX_ROUTE_LOOKUPS = 50;
/** How long after an episode ends its closing route is looked for. */
export const ROUTE_LOOKUP_SEC = 7 * 86_400;
/** How long episode and report rows are kept. */
export const RETENTION_SEC = 180 * 86_400;

const WEEK_SEC = 7 * 86_400;
/** `LoanStatus.Active`. */
const LOAN_ACTIVE = 0;

/** The event that names the internal match, in any of its three legs. */
export const INTERNAL_MATCH_EVENT = 'InternalMatchExecuted';
const MATCH_LEGS = ['loanIdA', 'loanIdB', 'loanIdC'] as const;

/** The edge every loan status write emits (`LibLifecycle`). The route is
 *  read from the transaction whose edge took the loan out of Active, so a
 *  partial match or a partial liquidation, which leave it Active, is never
 *  taken for the close. */
export const STATUS_CHANGED_EVENT = 'LoanStatusChanged';
/** The route a status out of Active names when its transaction carries no
 *  route event naming the loan, by `LoanStatus` value. */
const ROUTE_BY_STATUS: Readonly<Record<number, string>> = {
  1: 'repaid',
  2: 'default',
  3: 'settled',
  4: 'fallback',
  5: 'internal-match',
};
const LOAN_INTERNAL_MATCHED = 5;

/** The other events that end a loan's liquidatable stretch, each with the
 *  route name the record keeps. Each names the loan as `loanId`. */
export const CLOSING_ROUTES: Readonly<Record<string, string>> = {
  HFLiquidationTriggered: 'hf-liquidation',
  LoanPartiallyLiquidated: 'partial-liquidation',
  LiquidationDiscounted: 'discounted-liquidation',
  LiquidationFallback: 'fallback',
  LoanRepaid: 'repaid',
  LoanDefaulted: 'default',
};

/** What one look found for one loan. */
export type Look =
  /** A read failed: nothing is concluded about the loan this run. */
  | { kind: 'unread' }
  /** The loan is not Active. */
  | { kind: 'closed' }
  /** The internal match switch is off. */
  | { kind: 'switch-off' }
  /** Active and not liquidatable. */
  | { kind: 'cured' }
  /** Liquidatable and inside the window: only an internal match may close it. */
  | { kind: 'in-window'; ltvBps: bigint; ceilingBps: bigint }
  /** Liquidatable at or past the window's ceiling: the outside routes are open. */
  | { kind: 'above-window'; ltvBps: bigint; ceilingBps: bigint };

/** The figures a look reads for one loan; undefined where the read failed. */
export interface LoanReading {
  status?: number;
  thresholdBps?: number;
  ltvBps?: bigint;
  hf?: bigint;
}

/**
 * The window rule as `LibInternalMatchPriority.window` states it, plus the
 * health factor below 1 that makes a loan liquidatable at all. A loan whose
 * threshold is zero has no window (the contract's own early return) and is
 * read as unread, since no episode can open or end on it.
 */
export function classifyLook(r: LoanReading, cfg: { enabled: boolean; windowBps: bigint }): Look {
  if (r.status === undefined) return { kind: 'unread' };
  if (r.status !== LOAN_ACTIVE) return { kind: 'closed' };
  if (!cfg.enabled) return { kind: 'switch-off' };
  if (r.hf === undefined) return { kind: 'unread' };
  if (r.hf >= HF_LIQUIDATION_THRESHOLD) return { kind: 'cured' };
  if (r.thresholdBps === undefined || r.thresholdBps === 0 || r.ltvBps === undefined) return { kind: 'unread' };
  const ceilingBps = BigInt(r.thresholdBps) + cfg.windowBps;
  return r.ltvBps < ceilingBps
    ? { kind: 'in-window', ltvBps: r.ltvBps, ceilingBps }
    : { kind: 'above-window', ltvBps: r.ltvBps, ceilingBps };
}

/** An open episode as the look reads it. */
interface OpenEpisode {
  id: number;
  loan_id: string;
  last_previewed_at: number | null;
}

/** What the module needs; every chain read is at `block`. */
export interface MatchAvailabilityDeps {
  keeperDb: D1Database;
  ledger: EventLedger;
  client: ReadClient & Pick<PublicClient, 'simulateCalls'>;
  chainId: number;
  chainName: string;
  diamond: Address;
  /** The platform keeper's address: the preview's caller, and how a match is
   *  told to be the platform's. */
  keeper: Address;
  /** The block the liquidator's scan was pinned to. */
  block: bigint;
  nowSec: number;
  /** No chain read or preview starts after this. */
  deadlineMs: number;
  /** Clock for the deadline checks (tests). */
  nowMs?: () => number;
}

/** What one look did, for its log line and tests. */
export interface LookReport {
  switchOn: boolean | null;
  inWindow: number;
  opened: number;
  ended: number;
  previews: { match: number; noMatch: number; unread: number };
  /** Loans the look limit left unread this run: liquidatable loans with no
   *  open episode, and open episodes. */
  skipped: { new: number; open: number };
  routesResolved: number;
}

const emptyReport = (): LookReport => ({
  switchOn: null,
  inWindow: 0,
  opened: 0,
  ended: 0,
  previews: { match: 0, noMatch: 0, unread: 0 },
  skipped: { new: 0, open: 0 },
  routesResolved: 0,
});

/** What {@link byDeadline} answers for a read the run's deadline cut short. */
const LATE: unique symbol = Symbol('late');

/**
 * `read`, or {@link LATE} once the run's deadline passes, whichever comes
 * first. Every chain read this pass makes goes through it, so the pass, which
 * the liquidator awaits, returns by the deadline however slow the node is. A
 * read cut short is left to settle on its own and its answer is dropped.
 */
async function byDeadline<T>(read: Promise<T>, deadlineMs: number, nowMs: () => number): Promise<T | typeof LATE> {
  read.catch(() => undefined);
  const left = deadlineMs - nowMs();
  if (left <= 0) return LATE;
  // Past setTimeout's range there is no deadline to keep (tests run without).
  if (left > 2_147_483_647) return read;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read, new Promise<typeof LATE>((resolve) => (timer = setTimeout(() => resolve(LATE), left)))]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One look on one network. `liquidatable` is the scan's loans with a health
 * factor below 1, lowest first. Never throws on a chain or ledger failure; a
 * database failure propagates to the caller, which is fail-open.
 */
export async function observeMatchAvailability(
  deps: MatchAvailabilityDeps,
  liquidatable: readonly bigint[],
): Promise<LookReport> {
  const report = emptyReport();
  const nowMs = deps.nowMs ?? Date.now;
  const diamond = deps.diamond.toLowerCase();
  const open = (
    await deps.keeperDb
      .prepare(
        `SELECT id, loan_id, last_previewed_at FROM match_availability_episode
          WHERE chain_id = ? AND diamond = ? AND ended_at IS NULL`,
      )
      .bind(deps.chainId, diamond)
      .all<OpenEpisode>()
  ).results ?? [];
  const openByLoan = new Map(open.map((e) => [e.loan_id, e]));

  if (nowMs() < deps.deadlineMs && (liquidatable.length > 0 || open.length > 0)) {
    await look(deps, report, liquidatable, openByLoan, diamond, nowMs);
  } else if (nowMs() >= deps.deadlineMs) {
    console.log(`[keeper] match-availability chain=${deps.chainName} run deadline reached; no look this run`);
  }
  report.routesResolved = await resolveRoutes(deps, diamond);
  return report;
}

async function look(
  deps: MatchAvailabilityDeps,
  report: LookReport,
  liquidatable: readonly bigint[],
  openByLoan: Map<string, OpenEpisode>,
  diamond: string,
  nowMs: () => number,
): Promise<void> {
  const { client, block } = deps;
  let cfg: { enabled: boolean; windowBps: bigint };
  try {
    // Read by position, not name: #4131 appends a fourth return
    // (`incentiveSet`) after the two this reads.
    const read = await byDeadline(
      client.readContract({
        address: deps.diamond,
        abi: CONFIG_ABI,
        functionName: 'getInternalMatchConfigBundle',
        blockNumber: block,
      }),
      deps.deadlineMs,
      nowMs,
    );
    if (read === LATE) throw new Error('run deadline reached');
    const bundle = read as readonly unknown[];
    if (typeof bundle[0] !== 'boolean' || typeof bundle[1] !== 'bigint') throw new Error('unexpected config shape');
    cfg = { enabled: bundle[0], windowBps: bundle[1] };
  } catch (err) {
    console.error(
      `[keeper] match-availability chain=${deps.chainName} config read failed; no look this run: ${redactedError(err, { stack: false }).slice(0, 200)}`,
    );
    return;
  }
  report.switchOn = cfg.enabled;
  // Nothing can be in the window while the switch is off, so with no open
  // episode to end there is nothing to read.
  if (!cfg.enabled && openByLoan.size === 0) return;

  const lookedAt = await readLookedAt(deps, diamond);
  const ids = chooseLookLoans([...openByLoan.keys()], cfg.enabled ? liquidatable : [], lookedAt, report);
  // Stamped before the reads: an attempted look counts whether or not its
  // reads succeed, so a loan whose reads keep failing cannot hold its place.
  await recordLooked(deps, diamond, ids);
  await recordLookWeek(deps, diamond, report.skipped);
  const calls = ids.flatMap((id) => [
    { address: deps.diamond, abi: LOAN_ABI, functionName: 'getLoanDetails', args: [id] },
    { address: deps.diamond, abi: RISK_ABI, functionName: 'calculateLTV', args: [id] },
    { address: deps.diamond, abi: RISK_ABI, functionName: 'calculateHealthFactor', args: [id] },
  ]);
  // One aggregate, never the per-entry serial retry (about 300 calls), and
  // bounded by the run's deadline: what it has not answered by then is an
  // unread look. A read-only metric must never hold up the liquidator.
  const read = await byDeadline(
    batchedRead(client, calls, `match-availability chain=${deps.chainName}`, block, 'unread'),
    deps.deadlineMs,
    nowMs,
  );
  if (read === LATE) console.log(`[keeper] match-availability chain=${deps.chainName} run deadline reached; this look is unread`);
  const results = read === LATE ? [] : read;

  // Every open episode is checked for its end; the in-window loans wait for
  // the preview budget below.
  const inWindow: { id: bigint; key: string; l: Extract<Look, { kind: 'in-window' }>; episode: OpenEpisode | undefined }[] = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!;
    const key = id.toString();
    const reading = readingFrom(results[3 * i], results[3 * i + 1], results[3 * i + 2]);
    const l = classifyLook(reading, cfg);
    const episode = openByLoan.get(key);
    if (l.kind === 'unread') {
      // The loan's reads failed: nothing is concluded, so the episode neither
      // ends nor counts as seen in the window. It is still a look that could
      // not tell, and the record says so; a loan with no open episode has no
      // record to count it in.
      if (episode) await countUnreadLook(deps, episode.id);
      continue;
    }
    if (l.kind !== 'in-window') {
      if (episode) {
        await endEpisode(deps, episode.id, l);
        report.ended += 1;
      }
      continue;
    }
    inWindow.push({ id, key, l, episode });
  }

  // The budget goes to the longest-unpreviewed loans first: a loan new to the
  // window, or an episode never previewed, before one previewed earlier. So
  // with more loans in the window than the budget, the budget rotates and
  // every episode is read in turn, rather than the same leading ones on every
  // run. The sort is stable, so ties keep the look's order (open episodes,
  // then the riskiest new loans).
  const order = inWindow
    .map((w, i) => ({ i, at: w.episode?.last_previewed_at ?? null }))
    .sort((a, b) => (a.at === b.at ? 0 : a.at === null ? -1 : b.at === null ? 1 : a.at - b.at))
    .map((x) => x.i);
  const previewOf = new Map<number, MatchPreview>();
  for (const i of order) {
    if (previewOf.size >= MAX_PREVIEWS || nowMs() >= deps.deadlineMs) break;
    const preview = await byDeadline(
      previewMatchLiquidation({
        client,
        diamond: deps.diamond,
        account: deps.keeper,
        loanId: inWindow[i]!.id,
        blockNumber: block,
      }),
      deps.deadlineMs,
      nowMs,
    );
    // A preview the deadline cut short is unread, and none starts after it.
    previewOf.set(i, preview === LATE ? 'unknown' : preview);
    if (preview === LATE) break;
  }

  for (let i = 0; i < inWindow.length; i++) {
    const { key, l, episode } = inWindow[i]!;
    report.inWindow += 1;
    const previewed = previewOf.has(i);
    const preview: MatchPreview = previewOf.get(i) ?? 'unknown';
    if (preview === 'match') report.previews.match += 1;
    else if (preview === 'no-match') report.previews.noMatch += 1;
    else report.previews.unread += 1;
    if (!episode) report.opened += 1;
    await recordInWindow(deps, diamond, key, episode?.id ?? null, l, preview, previewed);
  }
}

/**
 * The loans one look reads, at most {@link MAX_LOOK_LOANS}, from two pools:
 * open episodes, and liquidatable loans with no open episode, which keep
 * {@link NEW_LOOK_ROOM} of the limit while open episodes would fill it (either
 * pool's unused room goes to the other). Within each pool the loans least
 * recently LOOKED AT go first (never looked at before any), whatever the look
 * found, so every loan in either pool is read in turn: a loan whose reads keep
 * failing, or that keeps reading outside the window, cannot hold its place.
 * Ties keep the given order (the scan's, riskiest first). What the limit
 * leaves unread is counted in `report.skipped`.
 */
export function chooseLookLoans(
  openLoans: readonly string[],
  liquidatable: readonly bigint[],
  lookedAt: ReadonlyMap<string, number>,
  report: LookReport,
): bigint[] {
  const oldestFirst = (ids: string[]) =>
    ids
      .map((id, i) => ({ id, i, at: lookedAt.get(id) ?? -1 }))
      .sort((a, b) => a.at - b.at || a.i - b.i)
      .map((x) => BigInt(x.id));
  const openKeys = new Set(openLoans);
  const freshKeys: string[] = [];
  const seen = new Set<string>();
  for (const id of liquidatable) {
    const key = id.toString();
    if (openKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    freshKeys.push(key);
  }
  const open = oldestFirst([...openKeys]);
  const fresh = oldestFirst(freshKeys);
  const freshTake = Math.min(fresh.length, Math.max(MAX_LOOK_LOANS - open.length, NEW_LOOK_ROOM));
  const openTake = Math.min(open.length, MAX_LOOK_LOANS - freshTake);
  report.skipped = { new: fresh.length - freshTake, open: open.length - openTake };
  return [...open.slice(0, openTake), ...fresh.slice(0, freshTake)];
}

/** When each loan was last looked at on this network, from the look record. */
async function readLookedAt(deps: MatchAvailabilityDeps, diamond: string): Promise<Map<string, number>> {
  const rows =
    (
      await deps.keeperDb
        .prepare(`SELECT loan_id, last_looked_at FROM match_availability_loan_look WHERE chain_id = ? AND diamond = ?`)
        .bind(deps.chainId, diamond)
        .all<{ loan_id: string; last_looked_at: number }>()
    ).results ?? [];
  return new Map(rows.map((r) => [r.loan_id, r.last_looked_at]));
}

/**
 * Stamp this look on every loan it reads, and drop the rows of loans not
 * looked at for {@link LOOK_RECORD_SEC}: a loan back after that is ordered as
 * never looked at, which is where it belongs.
 */
async function recordLooked(deps: MatchAvailabilityDeps, diamond: string, ids: readonly bigint[]): Promise<void> {
  const db = deps.keeperDb;
  await db.batch([
    ...ids.map((id) =>
      db
        .prepare(
          `INSERT INTO match_availability_loan_look (chain_id, diamond, loan_id, last_looked_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (chain_id, diamond, loan_id) DO UPDATE SET last_looked_at = excluded.last_looked_at`,
        )
        .bind(deps.chainId, diamond, id.toString(), deps.nowSec),
    ),
    db
      .prepare(`DELETE FROM match_availability_loan_look WHERE chain_id = ? AND last_looked_at < ?`)
      .bind(deps.chainId, deps.nowSec - LOOK_RECORD_SEC),
  ]);
}

/** Count this look and what its limit left unread, for the week's report. */
async function recordLookWeek(
  deps: MatchAvailabilityDeps,
  diamond: string,
  skipped: LookReport['skipped'],
): Promise<void> {
  await deps.keeperDb
    .prepare(
      `INSERT INTO match_availability_look_week (chain_id, diamond, week_start, looks, skipped_new, skipped_open)
       VALUES (?, ?, ?, 1, ?, ?)
       ON CONFLICT (chain_id, diamond, week_start) DO UPDATE SET
         looks = looks + 1, skipped_new = skipped_new + excluded.skipped_new,
         skipped_open = skipped_open + excluded.skipped_open`,
    )
    .bind(deps.chainId, diamond, weekStart(deps.nowSec), skipped.new, skipped.open)
    .run();
}

/** The look's figures for one loan from its three reads. */
function readingFrom(
  details: { status: string; result?: unknown } | undefined,
  ltv: { status: string; result?: unknown } | undefined,
  hf: { status: string; result?: unknown } | undefined,
): LoanReading {
  const r: LoanReading = {};
  if (details?.status === 'success' && typeof details.result === 'object' && details.result !== null) {
    const rec = details.result as Record<string, unknown>;
    if (typeof rec.status === 'number') r.status = rec.status;
    if (typeof rec.liquidationLtvBpsAtInit === 'number') r.thresholdBps = rec.liquidationLtvBpsAtInit;
  }
  if (ltv?.status === 'success' && typeof ltv.result === 'bigint') r.ltvBps = ltv.result;
  if (hf?.status === 'success' && typeof hf.result === 'bigint') r.hf = hf.result;
  return r;
}

async function recordInWindow(
  deps: MatchAvailabilityDeps,
  diamond: string,
  loanId: string,
  episodeId: number | null,
  l: Extract<Look, { kind: 'in-window' }>,
  preview: MatchPreview,
  previewed: boolean,
): Promise<void> {
  const answered = preview === 'unknown' ? 0 : 1;
  const available = preview === 'match' ? 1 : 0;
  const at = deps.nowSec;
  if (episodeId === null) {
    await deps.keeperDb
      .prepare(
        `INSERT INTO match_availability_episode
           (chain_id, diamond, loan_id, opened_at, opened_block, open_ltv_bps, ceiling_bps,
            looks, available_looks, unread_looks, first_available_at, last_available_at, last_seen_at,
            last_previewed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        deps.chainId,
        diamond,
        loanId,
        at,
        Number(deps.block),
        Number(l.ltvBps),
        Number(l.ceilingBps),
        answered,
        available,
        1 - answered,
        available ? at : null,
        available ? at : null,
        at,
        previewed ? at : null,
      )
      .run();
    return;
  }
  await deps.keeperDb
    .prepare(
      `UPDATE match_availability_episode
          SET looks = looks + ?, available_looks = available_looks + ?, unread_looks = unread_looks + ?,
              first_available_at = CASE WHEN ? = 1 THEN COALESCE(first_available_at, ?) ELSE first_available_at END,
              last_available_at = CASE WHEN ? = 1 THEN ? ELSE last_available_at END,
              last_seen_at = ?,
              last_previewed_at = CASE WHEN ? = 1 THEN ? ELSE last_previewed_at END
        WHERE id = ?`,
    )
    .bind(answered, available, 1 - answered, available, at, available, at, at, previewed ? 1 : 0, at, episodeId)
    .run();
}

/** One more look at an open episode that could not tell, from a failed read. */
async function countUnreadLook(deps: MatchAvailabilityDeps, id: number): Promise<void> {
  await deps.keeperDb
    .prepare(`UPDATE match_availability_episode SET unread_looks = unread_looks + 1 WHERE id = ? AND ended_at IS NULL`)
    .bind(id)
    .run();
}

async function endEpisode(deps: MatchAvailabilityDeps, id: number, l: Exclude<Look, { kind: 'unread' | 'in-window' }>): Promise<void> {
  const outcome =
    l.kind === 'closed' ? 'closed' : l.kind === 'cured' ? 'cured' : l.kind === 'switch-off' ? 'switch_off' : 'left_upward';
  // A closed loan's route says how it closed; a loan that left upward is
  // closed later by an outside route (or a match), which is looked for too.
  const pending = outcome === 'closed' || outcome === 'left_upward' ? 1 : 0;
  await deps.keeperDb
    .prepare(
      `UPDATE match_availability_episode
          SET ended_at = ?, ended_block = ?, outcome = ?, route_pending = ?
        WHERE id = ? AND ended_at IS NULL`,
    )
    .bind(deps.nowSec, Number(deps.block), outcome, pending, id)
    .run();
}

interface PendingRoute {
  id: number;
  loan_id: string;
  opened_block: number;
  ended_block: number;
  ended_at: number;
  outcome: string;
}

/**
 * Look in the event log for the route that closed each ended episode still
 * waiting for one. A ledger that cannot be read leaves them waiting; past
 * {@link ROUTE_LOOKUP_SEC} the route is recorded `unresolved`.
 */
async function resolveRoutes(deps: MatchAvailabilityDeps, diamond: string): Promise<number> {
  const pending = (
    await deps.keeperDb
      .prepare(
        `SELECT id, loan_id, opened_block, ended_block, ended_at, outcome FROM match_availability_episode
          WHERE chain_id = ? AND diamond = ? AND route_pending = 1
          ORDER BY COALESCE(route_looked_at, 0) ASC, ended_at ASC LIMIT ?`,
      )
      .bind(deps.chainId, diamond, MAX_ROUTE_LOOKUPS)
      .all<PendingRoute>()
  ).results ?? [];
  if (pending.length === 0) return 0;
  // Stamped on every episode this run looks up, found or not, so episodes
  // whose route is never found cannot hold the lookups from newer ones.
  await deps.keeperDb.batch(
    pending.map((p) =>
      deps.keeperDb.prepare(`UPDATE match_availability_episode SET route_looked_at = ? WHERE id = ?`).bind(deps.nowSec, p.id),
    ),
  );
  const loans = [...new Set(pending.map((p) => p.loan_id))];
  const edges = await deps.ledger.matching(deps.chainId, [STATUS_CHANGED_EVENT], 'loanId', loans);
  if (edges === null) return 0;
  const rows: LedgerRow[] = [];
  for (const leg of MATCH_LEGS) {
    const got = await deps.ledger.matching(deps.chainId, [INTERNAL_MATCH_EVENT], leg, loans);
    if (got === null) return 0;
    rows.push(...got);
  }
  const others = await deps.ledger.matching(deps.chainId, Object.keys(CLOSING_ROUTES), 'loanId', loans);
  if (others === null) return 0;
  rows.push(...others);
  const byPos = (a: LedgerRow, b: LedgerRow) => a.block - b.block || a.log - b.log;
  edges.sort(byPos);
  rows.sort(byPos);

  let resolved = 0;
  for (const p of pending) {
    // A loan that closed straight from the window closed between the last
    // look in it and the one that found it closed; one that left upward is
    // closed after it left. Either way the close is the edge out of Active:
    // a partial match or partial liquidation before it leaves the loan open.
    const from = p.outcome === 'left_upward' ? p.ended_block : p.opened_block;
    const close = edges.find(
      (e) => e.block >= from && argText(e.args.loanId) === p.loan_id && Number(argText(e.args.from)) === LOAN_ACTIVE,
    );
    if (close) {
      await recordRoute(deps, p, close, rows.filter((r) => r.tx === close.tx && namesLoan(r, p.loan_id)));
      resolved += 1;
    } else if (deps.nowSec - p.ended_at >= ROUTE_LOOKUP_SEC) {
      await deps.keeperDb
        .prepare(`UPDATE match_availability_episode SET route = 'unresolved', route_pending = 0 WHERE id = ?`)
        .bind(p.id)
        .run();
    }
  }
  return resolved;
}

const argText = (v: unknown): string | null =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint' ? String(v) : null;

function namesLoan(row: LedgerRow, loanId: string): boolean {
  if (row.kind === INTERNAL_MATCH_EVENT) return MATCH_LEGS.some((leg) => argText(row.args[leg]) === loanId);
  return row.kind in CLOSING_ROUTES && argText(row.args.loanId) === loanId;
}

/**
 * Record how an episode's loan closed, from the edge that took it out of
 * Active and the route events naming the loan in that same transaction.
 */
async function recordRoute(
  deps: MatchAvailabilityDeps,
  p: PendingRoute,
  close: LedgerRow,
  sameTx: readonly LedgerRow[],
): Promise<void> {
  const to = Number(argText(close.args.to));
  const match = sameTx.find((r) => r.kind === INTERNAL_MATCH_EVENT);
  if (to === LOAN_INTERNAL_MATCHED) {
    const matcher = match ? argText(match.args.matcher)?.toLowerCase() : undefined;
    const who = matcher === undefined ? null : matcher === deps.keeper.toLowerCase() ? 'platform' : 'outside';
    // Only a loan that closed straight from the window was matched IN it; a
    // match after the loan left upward is recorded as that episode's route.
    const outcome = p.outcome === 'closed' ? 'matched' : p.outcome;
    await deps.keeperDb
      .prepare(
        `UPDATE match_availability_episode
            SET outcome = ?, matcher = ?, route = 'internal-match', route_pending = 0
          WHERE id = ?`,
      )
      .bind(outcome, who, p.id)
      .run();
    return;
  }
  // A route event of the closing transaction names the route; else the
  // status it closed to does. A match in that transaction that did not close
  // the loan is not its route.
  const named = sameTx.find((r) => r.kind in CLOSING_ROUTES);
  const route = named ? CLOSING_ROUTES[named.kind]! : (ROUTE_BY_STATUS[to] ?? 'unresolved');
  await deps.keeperDb
    .prepare(`UPDATE match_availability_episode SET route = ?, route_pending = 0 WHERE id = ?`)
    .bind(route, p.id)
    .run();
}

// ─── The weekly report ────────────────────────────────────────────────────

/** The Monday 00:00 UTC that opens the week holding `sec`. */
export function weekStart(sec: number): number {
  const day = Math.floor(sec / 86_400);
  // 1970-01-01 was a Thursday: day 0 is weekday 3 counting Monday as 0.
  const weekday = (day + 3) % 7;
  return (day - weekday) * 86_400;
}

/** The week's figures for one network. */
export interface WeekFigures {
  seen: number;
  available: number;
  matched: number;
  matchedOutside: number;
  leftUnmatched: number;
  stillOpen: number;
  /** Median seconds a match stayed available, over the available episodes
   *  that have ended; null when none has. */
  medianAvailableSec: number | null;
  unreadLooks: number;
  looks: number;
  /** The week's looks, and what their loan limit left unread: sightings of
   *  liquidatable loans with no open episode, and of open episodes. */
  runs: number;
  skippedNew: number;
  skippedOpen: number;
}

interface EpisodeRow {
  first_available_at: number | null;
  last_available_at: number | null;
  ended_at: number | null;
  outcome: string | null;
  matcher: string | null;
  looks: number;
  unread_looks: number;
  /** 1 while the closing route is still being looked for. */
  route_pending: number;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

/**
 * The figures for episodes OPENED in the week. A match stayed available from
 * the first look that found one to the match, or, when the episode ended
 * another way, to the last look that found one.
 */
export function weekFigures(rows: readonly EpisodeRow[]): WeekFigures {
  const f: WeekFigures = {
    seen: rows.length,
    available: 0,
    matched: 0,
    matchedOutside: 0,
    leftUnmatched: 0,
    stillOpen: 0,
    medianAvailableSec: null,
    unreadLooks: 0,
    looks: 0,
    runs: 0,
    skippedNew: 0,
    skippedOpen: 0,
  };
  const spans: number[] = [];
  for (const r of rows) {
    f.looks += r.looks + r.unread_looks;
    f.unreadLooks += r.unread_looks;
    if (r.first_available_at === null) continue;
    f.available += 1;
    if (r.ended_at === null) {
      f.stillOpen += 1;
      continue;
    }
    if (r.outcome === 'matched') {
      f.matched += 1;
      if (r.matcher === 'outside') f.matchedOutside += 1;
      spans.push(r.ended_at - r.first_available_at);
    } else if (r.outcome === 'closed' && r.route_pending === 1) {
      // Closed straight from the window, its route not yet found: neither a
      // match nor a departure can be claimed, so it counts as still open.
      f.stillOpen += 1;
    } else {
      // Cured, left upward, switched off, or closed by a route that was not
      // an internal match (a match would have made the outcome `matched`).
      // A closed loan whose route stayed `unresolved` had no match in the
      // event log within seven days, so it too left unmatched.
      f.leftUnmatched += 1;
      spans.push((r.last_available_at ?? r.first_available_at) - r.first_available_at);
    }
  }
  f.medianAvailableSec = median(spans);
  return f;
}

const pct = (n: number, of: number) => (of === 0 ? '-' : `${Math.round((100 * n) / of)}%`);
const dur = (sec: number) => (sec < 120 ? `${sec}s` : sec < 7200 ? `${Math.round(sec / 60)}m` : `${(sec / 3600).toFixed(1)}h`);

/** The report's lines for one network and week. */
export function reportLines(f: WeekFigures, switchOn: boolean | null): string[] {
  const of = f.available;
  return [
    `Internal match switch now: ${switchOn === null ? 'unknown (config read failed)' : switchOn ? 'on' : 'off'}`,
    `Episodes seen: ${f.seen}`,
    `With a match available: ${f.available} (${pct(f.available, f.seen)})`,
    `  matched: ${f.matched} (${pct(f.matched, of)})`,
    `  matched by an outside matcher: ${f.matchedOutside} (${pct(f.matchedOutside, of)})`,
    `  left the window unmatched: ${f.leftUnmatched} (${pct(f.leftUnmatched, of)})`,
    `  still open or route not yet known: ${f.stillOpen} (${pct(f.stillOpen, of)})`,
    `Median time a match stayed available: ${f.medianAvailableSec === null ? '-' : dur(f.medianAvailableSec)}`,
    `Looks that could not tell: ${f.unreadLooks} of ${f.looks}`,
    `Left unread by the ${MAX_LOOK_LOANS}-loan look limit, over ${f.runs} looks: ${f.skippedNew} sightings of liquidatable loans not yet in an episode, ${f.skippedOpen} of open episodes`,
  ];
}

export const REPORT_FOOTER =
  'Read-only; sends nothing. Times are the keeper\'s looks, about one a minute, so each figure is known to within a look, and a loan in and out of the window between two looks is not seen. Episodes are counted in the week they opened.';

/** Sends one network's report for a closed week. The caller supplies the
 *  delivery so the module stays free of the ops channel. */
export async function weeklyMatchAvailabilityReport(
  deps: Pick<MatchAvailabilityDeps, 'keeperDb' | 'chainId' | 'chainName' | 'diamond' | 'nowSec'>,
  switchOn: boolean | null,
  deliver: (header: string, lines: string[], footer: string) => Promise<boolean>,
): Promise<'sent' | 'not-due' | 'failed'> {
  const diamond = deps.diamond.toLowerCase();
  const ws = weekStart(deps.nowSec) - WEEK_SEC;
  const done = await deps.keeperDb
    .prepare(`SELECT 1 AS x FROM match_availability_report WHERE chain_id = ? AND diamond = ? AND week_start = ?`)
    .bind(deps.chainId, diamond, ws)
    .first<{ x: number }>();
  if (done) return 'not-due';
  const rows = (
    await deps.keeperDb
      .prepare(
        `SELECT first_available_at, last_available_at, ended_at, outcome, matcher, looks, unread_looks, route_pending
           FROM match_availability_episode
          WHERE chain_id = ? AND diamond = ? AND opened_at >= ? AND opened_at < ?`,
      )
      .bind(deps.chainId, diamond, ws, ws + WEEK_SEC)
      .all<EpisodeRow>()
  ).results ?? [];
  const lookWeek = await deps.keeperDb
    .prepare(
      `SELECT looks, skipped_new, skipped_open FROM match_availability_look_week
        WHERE chain_id = ? AND diamond = ? AND week_start = ?`,
    )
    .bind(deps.chainId, diamond, ws)
    .first<{ looks: number; skipped_new: number; skipped_open: number }>();
  const figures = weekFigures(rows);
  figures.runs = lookWeek?.looks ?? 0;
  figures.skippedNew = lookWeek?.skipped_new ?? 0;
  figures.skippedOpen = lookWeek?.skipped_open ?? 0;
  const day = new Date(ws * 1000).toISOString().slice(0, 10);
  const header = `Internal match availability, ${deps.chainName}, week from ${day} (UTC)`;
  if (!(await deliver(header, reportLines(figures, switchOn), REPORT_FOOTER))) return 'failed';
  await deps.keeperDb
    .prepare(`INSERT OR IGNORE INTO match_availability_report (chain_id, diamond, week_start, sent_at) VALUES (?, ?, ?, ?)`)
    .bind(deps.chainId, diamond, ws, deps.nowSec)
    .run();
  await deps.keeperDb.batch([
    deps.keeperDb
      .prepare(`DELETE FROM match_availability_episode WHERE chain_id = ? AND opened_at < ? AND ended_at IS NOT NULL AND route_pending = 0`)
      .bind(deps.chainId, deps.nowSec - RETENTION_SEC),
    deps.keeperDb
      .prepare(`DELETE FROM match_availability_report WHERE chain_id = ? AND week_start < ?`)
      .bind(deps.chainId, deps.nowSec - RETENTION_SEC),
    deps.keeperDb
      .prepare(`DELETE FROM match_availability_look_week WHERE chain_id = ? AND week_start < ?`)
      .bind(deps.chainId, deps.nowSec - RETENTION_SEC),
  ]);
  return 'sent';
}
