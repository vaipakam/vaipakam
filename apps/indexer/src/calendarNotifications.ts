/**
 * Calendar notification sweep (#1213 / E-11, PR 2) — the TIME-derived
 * inbox rows the event materializer can't produce: no contract event
 * fires when a due date approaches or a grace window opens quietly.
 *
 *   - `maturity_7d` — the loan is due within 7 days (borrower; they are
 *     the party who can act — repay, extend, or list collateral).
 *   - `maturity_1d` — the loan is due within 1 day (borrower).
 *   - `grace_entered` — the loan is past due and its grace window is
 *     running (BOTH parties, per the design table: the borrower can
 *     still repay with the late fee; the current lender-position holder
 *     learns a default — and their claim — may be near).
 *   - `grace_ended` — the grace window has CLOSED (BOTH parties, #2463
 *     follow-up): on the contract's own rule (`isLoanDefaultable`,
 *     strictly past `maturity + grace`) the loan can now be defaulted, so
 *     the lender can close it out and the borrower has lost the ordinary
 *     repay window. Fires for the first 7 days past grace end, then goes
 *     quiet — a loan that stays open longer is not re-announced, and a
 *     default, once triggered, arrives through its own event.
 *
 * Runs at the ingest scan tail (chainIndexer.ts), same fail-open
 * discipline as the event materializer: derived convenience rows must
 * never wedge a scan. Pure D1 — no RPC — so it covers ILLIQUID loans
 * too (calendar math needs no oracle), which is exactly the gap the
 * design calls out (HF alerts cover only liquid loans).
 *
 * Correctness notes:
 *   - The ORIGINAL maturity is computed from the LIVE `start_time + duration_days`
 *     columns (never the immutable `init_*` history): the LoanExtended
 *     handler rewrites both, so the milestone windows re-derive
 *     correctly after an extension. Partial repays do NOT move the
 *     maturity: since #641 every partial path (ERC-20 RepayFacet,
 *     rental #1188, SwapToRepayFacet) re-stamps only the dedicated
 *     interest clock (`interestAccrualStart`)
 *     and leaves the term tuple untouched — the D1 columns stay
 *     correct without a refresh.
 *   - The dedup key embeds the maturity timestamp, so an extension
 *     that pushes the due date out RE-ARMS the milestones (a fresh
 *     T-7d/T-1d row for the new date) while `INSERT OR IGNORE` keeps
 *     every per-maturity milestone one-shot across cron re-runs.
 *   - Rows are stamped with the scan's head block (`block_number`,
 *     `log_index = 0`): the feed orders + keyset-pages by chain order,
 *     and a NULL block would sort a cron row to the bottom AND fall out
 *     of every keyset continuation (`block_number < ?` is NULL-false) —
 *     the 0038 migration's "stamp the head block" note.
 *   - Maturity is the EFFECTIVE one (#2808): the original due date
 *     moved by the protocol's paused time since the loan's start, the
 *     D2 loan clock (#668 / #935, `LibLoanClock`), read from the pause
 *     log the config refresh snapshots beside the grace schedule
 *     (`pause_intervals_json`). The dedup key embeds it, so a pause that
 *     moves a due date re-arms its milestones for the new date, as an
 *     extension does. While a pause is in force every deadline moves
 *     with the clock, so nothing approaches and nothing is keyed: the
 *     sweep waits until the pause has ended on both clocks, and an
 *     unknown log defers it like an unknown grace schedule.
 *   - Grace length mirrors `LibVaipakam.gracePeriod` EXACTLY (Codex
 *     #1298 r1): when governance has set custom `graceBuckets`, the
 *     sweep consults the snapshotted array (the `protocol_config`
 *     row's `grace_buckets_json`, refreshed on `GraceBucketsUpdated`
 *     + the 6h backstop — see configSnapshot.ts); an empty/absent
 *     array means the compile-time default schedule, which is what
 *     the retail deploy runs.
 */

import {
  defaultGraceSeconds as defaultGraceSecondsRule,
  graceSecondsFromBuckets,
  loanMaturity,
  outageMoved,
  pausedSecondsAt,
  pauseLogFromJson,
  type OutageWindow,
  type PauseLog,
} from '@vaipakam/lib/loanClock';
import { graceBucketsFromJson, readOutageWindowSnapshot } from '@vaipakam/lib/loanClockSnapshot';
import {
  insertNotificationRows,
  recipientFor,
  type LoanParties,
  type NotifKind,
  type NotifRow,
} from './notifications';
import { redactedError } from '@vaipakam/lib/errorDescription';

/** One governance grace bucket as snapshotted (decimal strings — the
 *  bigint-safe serialization `configSnapshot.serializeTuple` writes). */
export interface GraceBucketJson {
  maxDurationDays: string;
  graceSeconds: string;
}

/** LibVaipakam.gracePeriod's zero-bucket default schedule — the one copy
 *  in `@vaipakam/lib/loanClock` (#2808), in this module's number units. */
export function defaultGraceSeconds(durationDays: number): number {
  return Number(defaultGraceSecondsRule(BigInt(durationDays)));
}

/**
 * The EFFECTIVE grace for a duration — LibVaipakam.gracePeriod's exact
 * semantics (Codex #1298 r1): no buckets → the compile-time default;
 * else walk in array order, `maxDurationDays == 0` is the catch-all,
 * the first bucket whose threshold strictly exceeds durationDays wins,
 * defensive fallback to the last entry.
 */
export function effectiveGraceSeconds(
  durationDays: number,
  buckets: GraceBucketJson[] | null,
): number {
  // The walk itself is the shared rule (#2808); only the snapshot's
  // decimal strings are converted here. A malformed bucket means the
  // default schedule, exactly as `graceCaseSql` falls back, so the SQL
  // filter and the planner can never disagree.
  const parsed: { maxDurationDays: bigint; graceSeconds: bigint }[] = [];
  for (const b of buckets ?? []) {
    const maxD = Number(b.maxDurationDays);
    const g = Number(b.graceSeconds);
    if (!Number.isFinite(maxD) || !Number.isFinite(g) || maxD < 0 || g < 0) {
      return defaultGraceSeconds(durationDays);
    }
    parsed.push({ maxDurationDays: BigInt(Math.floor(maxD)), graceSeconds: BigInt(Math.floor(g)) });
  }
  return Number(graceSecondsFromBuckets(parsed, BigInt(durationDays)));
}

const DAY = 86_400;
/** The widest DEFAULT grace bucket. The sweep's "recently matured" SQL
 *  window bound uses max(this, widest configured bucket) so a custom
 *  longer-than-30d grace can't fall out of the window early. */
const MAX_DEFAULT_GRACE_SECONDS = 30 * DAY;

/** The widest grace across the effective schedule — bounds the sweep's
 *  look-back so every loan still inside ANY possible grace window is
 *  selected. */
export function maxGraceSeconds(buckets: GraceBucketJson[] | null): number {
  if (!buckets || buckets.length === 0) return MAX_DEFAULT_GRACE_SECONDS;
  let max = 0;
  for (const b of buckets) max = Math.max(max, Number(b.graceSeconds));
  // Defensive: a malformed/empty-values array must never shrink the
  // window below the default (missing a live grace loan is worse than
  // scanning a few extra aged-out rows).
  return Math.max(max, MAX_DEFAULT_GRACE_SECONDS);
}

/**
 * The effective schedule as a SQL CASE over `duration_days` — so the
 * sweep's window predicate is PER-LOAN-grace-aware (Codex #1298 r2): a
 * loan past its OWN grace end emits nothing and must not occupy a
 * LIMIT slot (with the default 3d grace, 30d loans 4–30 days overdue
 * would otherwise fill the soonest-due prefix and starve the emitting
 * tail on every tick). Every number is validated (`Number.isFinite`)
 * before interpolation; any malformed bucket falls back to the default
 * CASE — the same values `effectiveGraceSeconds` computes in JS, so the
 * SQL filter and the planner can never disagree.
 */
export function graceCaseSql(buckets: GraceBucketJson[] | null): string {
  const DEFAULT_CASE =
    `CASE WHEN duration_days < 7 THEN 3600 ` +
    `WHEN duration_days < 30 THEN 86400 ` +
    `WHEN duration_days < 90 THEN 259200 ` +
    `WHEN duration_days < 180 THEN 604800 ` +
    `WHEN duration_days < 365 THEN 1209600 ` +
    `ELSE 2592000 END`;
  if (!buckets || buckets.length === 0) return DEFAULT_CASE;
  const whens: string[] = [];
  let catchAll: number | null = null;
  for (const b of buckets) {
    const maxD = Number(b.maxDurationDays);
    const g = Number(b.graceSeconds);
    if (!Number.isFinite(maxD) || !Number.isFinite(g) || maxD < 0 || g < 0) {
      return DEFAULT_CASE; // malformed snapshot → default (never inject)
    }
    if (maxD === 0) {
      catchAll = g; // the schedule's catch-all marker
    } else {
      whens.push(`WHEN duration_days < ${Math.floor(maxD)} THEN ${Math.floor(g)}`);
    }
  }
  // Defensive fallback mirrors effectiveGraceSeconds: a schedule with no
  // 0-marker uses the last entry's grace as the ELSE.
  const elseG =
    catchAll ?? Number(buckets[buckets.length - 1].graceSeconds);
  if (whens.length === 0) return `${Math.floor(elseG)}`; // constant grace
  return `CASE ${whens.join(' ')} ELSE ${Math.floor(elseG)} END`;
}

/** Fail-loud sweep bound: the maturity window (matured within max-grace + the grace_ended week,
 *  or due within 7d) should hold at most a few hundred loans per chain;
 *  if it ever exceeds this, log the truncation rather than silently
 *  skipping the tail (no-silent-caps rule). The window keeps shifting,
 *  so a transient overflow self-heals on later ticks. */
const SWEEP_LIMIT = 2000;

/** The log_index stamped on cron rows. Re-exported under its original
 *  name; the DEFINITION and the reasoning moved to `notifications.ts` as
 *  `DERIVED_LOG_INDEX` when the #2101 repair reintroduced the same defect
 *  it was written to prevent — a rule each new derived-row writer has to
 *  rediscover is one that will be missed again (#2190 r5). */
export { DERIVED_LOG_INDEX as CRON_LOG_INDEX } from './notifications';
import { DERIVED_LOG_INDEX } from './notifications';
import { _resetQuarantineAvailability, quarantineAvailability, quarantineExclusionSql } from './loanQuarantine';

/** The slice of a `loans` row the calendar planner needs. */
export interface CalendarLoanRow {
  loan_id: number;
  lender: string | null;
  borrower: string | null;
  lender_current_owner: string | null;
  borrower_current_owner: string | null;
  start_time: number;
  duration_days: number;
}

interface Milestone {
  kind: NotifKind;
  /** Window start relative to maturity (seconds; negative = before). */
  fromOffset: (durationDays: number, buckets: GraceBucketJson[] | null) => number;
  /** Window end relative to maturity (exclusive). */
  toOffset: (durationDays: number, buckets: GraceBucketJson[] | null) => number;
  recipients: 'borrower' | 'both';
  /** Which clock opens the window. A reminder (`wall`) is advice and may
   *  run on the Worker's clock; a lifecycle claim (`chain`) states what the
   *  CONTRACT now holds, so it is judged on the chain's own clock — the
   *  settled head's timestamp — and is withheld when that is unknown. */
  clock: 'wall' | 'chain';
}

/** How long past grace end `grace_ended` stays emittable. Bounds the
 *  sweep's look-back: without it every long-overdue open loan would sit in
 *  the window forever. A week covers a sweep outage of days; a loan still
 *  open after that has already been announced. */
export const GRACE_ENDED_WINDOW_SECONDS = 7 * DAY;

/** The four calendar milestones. Each fires once per (loan, maturity):
 *  T-7d and T-1d while the loan is still live; grace_entered from the
 *  due date until the grace window closes (past grace end a "grace
 *  running" nudge would be stale advice); grace_ended once the window has
 *  closed — STRICTLY after `maturity + grace`, the same comparison
 *  `DefaultedFacet.isLoanDefaultable` makes, so the row never says the
 *  window closed one second before the contract agrees. The terminal row
 *  for an actual default arrives via the default/liquidation events. */
const MILESTONES: Milestone[] = [
  { kind: 'maturity_7d', fromOffset: () => -7 * DAY, toOffset: () => 0, recipients: 'borrower', clock: 'wall' },
  { kind: 'maturity_1d', fromOffset: () => -1 * DAY, toOffset: () => 0, recipients: 'borrower', clock: 'wall' },
  {
    kind: 'grace_entered',
    fromOffset: () => 0,
    toOffset: (durationDays, buckets) => effectiveGraceSeconds(durationDays, buckets),
    recipients: 'both',
    clock: 'wall',
  },
  {
    kind: 'grace_ended',
    fromOffset: (durationDays, buckets) => effectiveGraceSeconds(durationDays, buckets) + 1,
    toOffset: (durationDays, buckets) =>
      effectiveGraceSeconds(durationDays, buckets) + GRACE_ENDED_WINDOW_SECONDS,
    recipients: 'both',
    // "Grace has ended" is the contract's own predicate, so it is read
    // against chain time: a wall clock that has run ahead of the chain (a
    // block gap, a stalled sequencer) must not announce it early.
    clock: 'chain',
  },
];

/**
 * Pure planner (exported for the unit test): which calendar rows are due
 * NOW for these active loans. `headBlock` stamps the rows' chain-order
 * position so the feed sorts them as current. `graceBuckets` is the
 * snapshotted governance schedule (null/empty = the default).
 */
export function planCalendarRows(
  chainId: number,
  loans: CalendarLoanRow[],
  nowSec: number,
  headBlock: number,
  graceBuckets: GraceBucketJson[] | null = null,
  /** The settled head's block timestamp, for `chain`-clock milestones.
   *  `null` withholds them: no lifecycle claim without the chain's time. */
  chainNowSec: number | null = null,
  /** The snapshotted pause log (#2808). Every interval on it has ended by
   *  both clocks — the sweep does not plan while one has not — so each
   *  loan's credit is the same at either clock. Empty = never paused. */
  pauseLog: PauseLog = [],
  /** The chain's latest sequencer outage window (#3525), read once per
   *  pass. A grace end inside it moves to its end, on chain
   *  (`LibLoanClock.graceEnd`), so the grace stages follow the moved end.
   *  `null` = not known: `grace_entered` keeps the unmoved end (it may stop
   *  a little early), and `grace_ended`, which states the contract's own
   *  "can be defaulted" predicate, is withheld until the window is known. */
  outage: OutageWindow | null = { downAt: 0n, windowEnd: 0n },
): NotifRow[] {
  const rows: NotifRow[] = [];
  for (const loan of loans) {
    if (loan.start_time <= 0) continue; // unhealed stub — no real clock yet
    // The EFFECTIVE due date — the loan clock's, never start + duration.
    const maturity = Number(
      loanMaturity(
        { startTime: BigInt(loan.start_time), durationDays: BigInt(loan.duration_days) },
        pauseLog,
        BigInt(nowSec),
      ),
    );
    const parties: LoanParties = {
      lender: loan.lender,
      borrower: loan.borrower,
      lenderCurrentOwner: loan.lender_current_owner,
      borrowerCurrentOwner: loan.borrower_current_owner,
      status: 'active',
      isSaleVehicle: false,
    };
    for (const m of MILESTONES) {
      const clockNow = m.clock === 'chain' ? chainNowSec : nowSec;
      if (clockNow === null) continue;
      let from = maturity + m.fromOffset(loan.duration_days, graceBuckets);
      let to = maturity + m.toOffset(loan.duration_days, graceBuckets);
      // #3525 — the grace stages run to and from the OUTAGE-MOVED grace end.
      if (m.kind === 'grace_entered' || m.kind === 'grace_ended') {
        if (m.kind === 'grace_ended' && outage === null) continue;
        const unmoved = maturity + effectiveGraceSeconds(loan.duration_days, graceBuckets);
        const shift =
          outage === null ? 0 : Number(outageMoved(BigInt(unmoved), outage)) - unmoved;
        to += shift;
        if (m.kind === 'grace_ended') from += shift;
      }
      if (clockNow < from || clockNow >= to) continue;
      const sides: ('lender' | 'borrower')[] =
        m.recipients === 'both' ? ['lender', 'borrower'] : ['borrower'];
      const seen = new Set<string>();
      for (const side of sides) {
        const recipient = recipientFor(parties, side);
        if (!recipient) continue;
        // Maturity in the key → an extension, or a pause that moves the
        // due date, re-arms; no block/log in the key → the milestone is
        // one-shot per (loan, maturity) no matter how many cron ticks
        // land inside its window.
        const dedupKey = `${chainId}:${recipient}:${m.kind}:${loan.loan_id}:${maturity}`;
        if (seen.has(dedupKey)) continue; // same wallet on both sides
        seen.add(dedupKey);
        rows.push({
          chainId,
          recipient,
          kind: m.kind,
          loanId: loan.loan_id,
          eventKind: null, // cron-derived — no source event
          blockNumber: headBlock,
          logIndex: DERIVED_LOG_INDEX, // above any real log in this block
          createdAt: nowSec,
          dedupKey,
        });
      }
    }
  }
  return rows;
}

/** What a sweep did — the inserted count feeds the push rail's
 *  `notification.created` invalidation key, and the affected loan ids
 *  ride the frame hints so client-side relevance scoping keeps the
 *  refetch on the wallets that hold those loans (Codex #1298 r3). */
export interface CalendarSweepResult {
  inserted: number;
  /** Distinct loan ids of the PLANNED rows when anything inserted —
   *  a partially-deduped tick may over-hint slightly, which is safe
   *  (hints only ever ADD relevance, never suppress). */
  loanIds: number[];
}

/** Zero-result sweep — also the scanned path's stand-in when the
 *  full-catch-up gate defers the sweep (exported for chainIndexer). */
export const EMPTY_SWEEP: CalendarSweepResult = { inserted: 0, loanIds: [] };

/**
 * The window SELECT the sweep runs, as one exported builder so the
 * query-plan test pins the EXACT production SQL against migration
 * 0040's `idx_loans_calendar_maturity` (Codex #1298 r4: without the
 * expression index SQLite picked idx_loans_chain_is_stub + a temp
 * B-tree for the ORDER BY, scaling each tick with the chain's whole
 * active set instead of the due/grace window). The fixed predicate
 * terms and the maturity expression must stay textually identical to
 * that index's definition — SQLite matches partial/expression indexes
 * structurally.
 */
/**
 * Has migration 0049 been applied to THIS database yet?
 *
 * The rule and the probe both live in `@vaipakam/lib` because the calendar
 * sweep is not the only lane that must respect the quarantine — the agent's
 * periodic-interest pre-notify sends payment-due messages off the same stored
 * status, in a different Worker (#2213 r2 `4011776403`). One rule, two
 * callers; see `loanQuarantine.ts` for why a probe rather than a caught
 * error, and why only a TRUE is cached.
 */
// The probe itself is the one the whole chain pass shares
// (`quarantineAvailability`, #2221).

/** Test seam: resets the shared probe, which caches across calls. */
export function _resetQuarantineTableProbe(): void {
  _resetQuarantineAvailability();
}

/**
 * `pausedSecondsAt(column)` as SQL, over a log whose every interval has
 * ENDED (#2808) — the sweep never builds it otherwise, because an open
 * interval's credit grows with the clock. The same walk as the contract:
 * the last interval starting at or before the value, plus the part of it
 * before the value. Every number is a validated bigint, never caller text.
 */
export function pausedAtSql(log: PauseLog, column: string): string {
  if (log.length === 0) return '0';
  const whens: string[] = [];
  for (let i = log.length - 1; i >= 0; i--) {
    const iv = log[i];
    if (iv.end > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('pausedAtSql: the log has an interval that has not ended');
    }
    whens.push(`WHEN ${column} >= ${iv.end} THEN ${iv.pausedBefore + (iv.end - iv.start)}`);
    whens.push(`WHEN ${column} >= ${iv.start} THEN ${iv.pausedBefore} + (${column} - ${iv.start})`);
  }
  return `(CASE ${whens.join(' ')} ELSE 0 END)`;
}

/** A loan's pause credit as SQL — the whole log's paused time less the part
 *  before the loan's start — or null for a chain never paused, which keeps
 *  the window query textually what it was before the loan clock. */
export function pauseCreditSql(log: PauseLog): string | null {
  if (log.length === 0) return null;
  return `(${pausedSecondsAt(log, log[log.length - 1].end)} - ${pausedAtSql(log, 'loans.start_time')})`;
}

export function calendarWindowSql(
  graceCase: string,
  withQuarantine = true,
  /** {@link pauseCreditSql}; null when the chain was never paused. */
  creditSql: string | null = null,
  /** The chain's latest sequencer outage window (#3525), as the planner
   *  receives it; `null` = not known. */
  outage: OutageWindow | null = { downAt: 0n, windowEnd: 0n },
): string {
  // The already-notified suppression legs (Codex #1298 r5, reworked r6)
  // drop loans whose CURRENT-stage rows all exist, so a saturated window
  // can't spend the LIMIT on INSERT OR IGNORE no-ops tick after tick and
  // starve the un-notified tail. Each probe reconstructs a dedup key
  // (`chain:recipient:kind:loan:maturity`) for the most advanced kind
  // due NOW (past grace end → grace_ended, past maturity → grace_entered,
  // within a day → maturity_1d, else maturity_7d); a stage crossing
  // changes the computed kind, so a loan re-enters the window exactly when
  // it has something new to emit.
  //
  // Every outer-column reference inside the correlated subqueries MUST
  // be `loans.`-qualified (Codex #1298 r6): notifications has its own
  // `chain_id`/`loan_id` columns, and an unqualified name resolves to
  // the INNER table — which both self-matches (any row's key trivially
  // contains its own chain/loan segments, suppressing across loans that
  // share recipient+maturity) and makes the RHS vary per `n` row,
  // turning the unique dedup-index lookup into a full history scan.
  //
  // Two probes because the borrower key alone is not faithful for the
  // grace stage (r6): the lender-position holder gets a grace row too,
  // and a mid-grace lender transfer mints a NEW recipient key — so a
  // grace-stage loan stays selectable until the CURRENT holder's key
  // exists (the zero/absent-lender guard keeps burned sides, which can
  // never be notified, from re-selecting the loan forever). Maturity
  // stages are borrower-only, so the borrower key suffices there. Both
  // grace stages are two-sided, so the lender leg probes the CURRENT
  // stage's kind rather than a fixed one — a fixed 'grace_entered' would
  // read as satisfied for a past-grace loan and suppress its grace_ended.
  //
  // The grace_ended arm compares against the CHAIN clock (its own bind,
  // NULL when the settled head's timestamp is unknown, which makes the arm
  // never match), the other arms against wall time — the same split the
  // planner's `Milestone.clock` makes (#2479 r2 `4267041963`). Deciding the
  // stage by wall time while the planner emits by chain time would suppress
  // a lagging chain's loan as "already announced" on its grace_entered rows,
  // or select it for a stage the planner then refuses to emit.
  //
  // TWO MATURITIES (#2808). `maturity` is the ORIGINAL due date, the
  // expression migration 0040 indexes: it carries the range prefilter and
  // the ORDER BY, so the window stays an index range scan. `effective` is
  // the loan clock's due date, the original moved by the loan's pause
  // credit, and every test that decides what a loan is owed — its stage,
  // its dedup key, its expiry — uses it. The credit is never negative, so
  // the prefilter's lower bound is widened by the whole log's paused time
  // and an exact upper bound on `effective` follows it. The order is by the
  // original date; two loans' effective dates differ from it by at most the
  // difference of their credits, which only reorders the LIMIT's tail.
  const maturity = `(loans.start_time + loans.duration_days * 86400)`;
  const effective = creditSql === null ? maturity : `(${maturity} + ${creditSql})`;
  // THE GRACE END THE PLANNER USES (#3525, Codex #4514 r1): moved to the end
  // of the outage window when it falls inside it. Judging the stage on the
  // unmoved end while the planner emits on the moved one would keep every
  // loan between the two selected (SQL asks for a grace_ended row the planner
  // will not yet write) and could fill the LIMIT. With the window unknown the
  // planner withholds grace_ended, so the stage never reaches it here either:
  // such a loan's current stage stays grace_entered, which it already holds.
  // The window's bounds are bigints from the chain read, inlined as integers.
  const unmovedGraceEnd = `(${effective} + ${graceCase})`;
  const graceEnd =
    outage === null || outage.windowEnd <= outage.downAt
      ? unmovedGraceEnd
      : `(CASE WHEN ${unmovedGraceEnd} >= ${outage.downAt} AND ${unmovedGraceEnd} < ${outage.windowEnd}
           THEN ${outage.windowEnd} ELSE ${unmovedGraceEnd} END)`;
  const endedArm = outage === null ? `0 AND ${graceEnd} < ?` : `${graceEnd} < ?`;
  // The loan's LAST emittable moment, so a loan that can emit nothing more
  // never takes a LIMIT slot (Codex #4514 r2): the end of the grace_ended week
  // past the moved grace end, or, with the window unknown, the unmoved grace
  // end itself, past which the planner emits neither grace stage.
  const lastEmittableLeg =
    outage === null
      ? `${unmovedGraceEnd} > ?`
      : `(${graceEnd} + ${GRACE_ENDED_WINDOW_SECONDS}) > ?`;
  const stageKind = `(CASE WHEN ${endedArm} THEN 'grace_ended'
                      WHEN ${effective} <= ? THEN 'grace_entered'
                      WHEN ${effective} - ? <= 86400 THEN 'maturity_1d'
                      ELSE 'maturity_7d' END)`;
  const borrowerRcpt = `LOWER(COALESCE(loans.borrower_current_owner, loans.borrower))`;
  const lenderRcpt = `LOWER(COALESCE(loans.lender_current_owner, loans.lender))`;
  return `SELECT loan_id, lender, borrower, lender_current_owner,
                borrower_current_owner, start_time, duration_days
           FROM loans
          WHERE loans.chain_id = ?
            AND status = 'active'
            AND is_stub = 0 AND is_sale_vehicle = 0
            -- QUARANTINED ROWS ARE NOT REMINDED ABOUT (#2212). A row the
            -- reconciliation pass could not settle is stored as active and
            -- may not be: an orphan the chain has never heard of, a row it
            -- could not read, one whose repair write failed, one in a state
            -- this build cannot project. Reminders fire once and are never
            -- retracted, so "prepare to repay" must not be derived from a
            -- row nobody has confirmed.
            --
            -- In SQL rather than as a post-select filter, and BEFORE the
            -- LIMIT: a quarantined row occupying a LIMIT slot would starve
            -- an emitting row behind it in the maturity order, which is the
            -- starvation the ORDER BY and the past-grace leg already exist
            -- to prevent.
            ${withQuarantine ? `AND ${quarantineExclusionSql('loans')}` : ''}
            AND start_time > 0
            AND ${maturity} BETWEEN ? AND ?
            AND ${effective} <= ?
            AND ${lastEmittableLeg}
            AND (
              NOT EXISTS (
                SELECT 1 FROM notifications n
                WHERE n.dedup_key = loans.chain_id || ':' || ${borrowerRcpt} || ':' ||
                  ${stageKind} || ':' || loans.loan_id || ':' || ${effective}
              )
              OR (
                ${effective} <= ?
                AND ${lenderRcpt} <> '0x0000000000000000000000000000000000000000'
                AND NOT EXISTS (
                  SELECT 1 FROM notifications n2
                  WHERE n2.dedup_key = loans.chain_id || ':' || ${lenderRcpt} || ':' ||
                    ${stageKind} || ':' || loans.loan_id || ':' || ${effective}
                )
              )
            )
          ORDER BY ${maturity} ASC
          LIMIT ${SWEEP_LIMIT}`;
}

/**
 * The sweep: SELECT the maturity-window slice of active loans and insert
 * any due milestone rows. Fail-open — a hiccup logs and returns an empty
 * result, never wedges the scan (same contract as
 * materializeNotifications).
 */
export async function sweepCalendarNotifications(
  db: D1Database,
  chainId: number,
  nowSec: number,
  headBlock: number,
  /**
   * Loans this tick's reconciliation could NOT establish — left out of the
   * sweep entirely (#2211 r3 `4011279296`).
   *
   * A row the chain has never heard of, one whose status could not be read,
   * one whose repair write failed, one carrying a status this build cannot
   * project: each is still sitting at `status = 'active'`, and each is
   * exactly what a missed terminal leaves behind. Reminding about one means
   * telling a holder to repay a loan that may already have ended — once,
   * unretractably.
   *
   * Per row rather than per tick on purpose. Deferring the whole sweep
   * because one row could not be read would withhold every OTHER loan's
   * reminder on that chain, and a persistently unreadable row would withhold
   * them indefinitely. The rows the pass DID establish are established, and
   * their holders should hear about them.
   */
  excludeLoanIds: ReadonlySet<number> = new Set(),
  /** The settled head's block timestamp (see `planCalendarRows`). */
  chainNowSec: number | null = null,
): Promise<CalendarSweepResult> {
  try {
    // The effective grace schedule — snapshotted governance buckets
    // (configSnapshot.ts refreshes on GraceBucketsUpdated + the 6h
    // backstop); null/absent column or empty array = the compile-time
    // default (Codex #1298 r1).
    const cfg = await db
      .prepare(
        `SELECT grace_buckets_json, pause_intervals_json FROM protocol_config WHERE chain_id = ?`,
      )
      .bind(chainId)
      .first<{ grace_buckets_json: string | null; pause_intervals_json: string | null }>();
    // UNKNOWN vs DEFINITIVE (Codex #1298 r5): a missing row or a NULL
    // column means the schedule was never successfully read (pre-0039
    // row, or the isolated getGraceBuckets read is still failing) — on
    // a chain with custom buckets the default schedule would be WRONG,
    // and calendar rows are never retracted. Skip the sweep until the
    // snapshot populates: the unpopulated-column force-refresh retries
    // on every near-head/quiet tick, and reminders have hours-to-days
    // of window, so the deferral costs nothing. A '[]' column is the
    // DEFINITIVE no-buckets state (default schedule applies).
    if (!cfg || cfg.grace_buckets_json === null) {
      console.warn(
        `[calendarNotifications] grace schedule not yet snapshotted for chain ${chainId} — sweep deferred`,
      );
      return EMPTY_SWEEP;
    }
    // THE PAUSE LOG, SAME DISCIPLINE (#2808). Every due date this sweep
    // keys on is the loan clock's, and that needs the log: NULL (not read
    // yet, or cleared after a pause event the refresh could not re-read)
    // or a value that does not parse is unknown, and a reminder keyed on
    // the original date would be early and is never retracted.
    let pauseLog: PauseLog | null = null;
    if (cfg.pause_intervals_json !== null) {
      try {
        pauseLog = pauseLogFromJson(JSON.parse(cfg.pause_intervals_json) as unknown);
      } catch {
        pauseLog = null;
      }
    }
    if (pauseLog === null) {
      console.warn(
        `[calendarNotifications] pause log ${
          cfg.pause_intervals_json === null ? 'not yet snapshotted' : 'unreadable'
        } for chain ${chainId} — sweep deferred`,
      );
      return EMPTY_SWEEP;
    }
    // AND NOTHING WHILE A PAUSE RUNS. While one is in force every open
    // loan's credit grows with the clock: no deadline approaches, and a
    // key on a moving date would re-arm every tick. The sweep resumes once
    // the last interval has ended by BOTH clocks — the planner's milestones
    // run on either — and from then each loan's credit is fixed until the
    // next pause.
    const clockFloor = chainNowSec === null ? nowSec : Math.min(nowSec, chainNowSec);
    const lastPause = pauseLog[pauseLog.length - 1];
    if (lastPause && lastPause.end > BigInt(clockFloor)) {
      console.warn(
        `[calendarNotifications] chain ${chainId}: the protocol is paused (or the pause ` +
          `ended after one of the sweep's clocks) — every due date is still moving, so ` +
          `no reminder is keyed this tick`,
      );
      return EMPTY_SWEEP;
    }
    const totalPaused = lastPause
      ? Number(lastPause.pausedBefore + (lastPause.end - lastPause.start))
      : 0;
    // The stored schedule is read whole or not at all: a reminder sent on the
    // default for a schedule that could not be read is never taken back. The
    // refresh writes the column again, so a damaged one does not stay.
    let stored: unknown;
    try {
      stored = JSON.parse(cfg.grace_buckets_json);
    } catch {
      stored = undefined;
    }
    if (graceBucketsFromJson(stored) === null) {
      console.warn(
        `[calendarNotifications] sweep skipped: the stored grace schedule for chain ${chainId} is damaged`,
      );
      return EMPTY_SWEEP;
    }
    const parsed = stored as GraceBucketJson[];
    const graceBuckets = parsed.length > 0 ? parsed : null;

    // Window: every real active loan whose maturity is within 7d ahead
    // (T-7d arm) or within the WIDEST possible grace plus the grace_ended
    // week behind (grace arms — bucket-derived so a custom longer-than-30d
    // grace can't fall out early). The arithmetic runs in SQLite so the
    // scan never loads the whole active set. Sale-vehicle/stub rows are
    // excluded (bookkeeping, not user loans); there is no loans-side
    // offset-vehicle flag — an offset acceptance re-originates a REAL
    // loan (0031's offers-only rationale), so those rows are
    // legitimately swept.
    //
    // ORDER BY maturity ASC — soonest-due first (Codex #1298 r1): if
    // the window ever holds more than SWEEP_LIMIT loans, the loans
    // whose one-shot windows are closing (in/near grace, T-1d) are
    // always in the served prefix; only the far-out T-7d tail defers,
    // and those have days of window left before their reminder is
    // late. A loan-id order would starve a fixed tail instead.
    //
    // The `maturity + <per-loan grace> + <grace_ended week> > now` leg
    // (Codex #1298 r2, widened for grace_ended) drops loans already past
    // their OWN last emittable moment IN SQL: they emit nothing,
    // so letting them occupy LIMIT slots (e.g. 30d loans 4–30 days
    // overdue under the default 3d grace, which the broad max-grace
    // look-back otherwise keeps selecting) would starve the emitting
    // tail. Every selected row is now pre-maturity or inside its own
    // grace — a LIMIT hit only ever defers rows that WOULD emit.
    // The SHARED probe (#2221): the chain pass opened the pass boundary before
    // this sweep runs, so a write-side close-out earlier in the pass has
    // already paid for the answer and this reads it. Not reopened here — that
    // would throw the paid-for answer away and ask again.
    const availability = await quarantineAvailability()(db);
    if (availability === 'unknown') {
      // DEFER THE WHOLE SWEEP (#2213 r13 `4013570995`). This is the one place
      // where "could not ask" must not be read as "not there": the sweep is
      // about to mint reminders that are never retracted, and dropping the
      // exclusion on a database whose table DOES exist would send them for
      // precisely the loans being held back — while announcing that the
      // migration was missing, sending an operator to a remedy that is not the
      // problem. One tick of silence on one chain is the cheaper error, and
      // the sweep already defers itself for the same kind of reason when
      // reconciliation has not established the live set.
      console.warn(
        `[calendarNotifications] chain ${chainId}: DEFERRED — could not
         establish whether loan_reconcile_quarantine exists, so whether any
         loan is being held back is unknown. No reminders are minted this
         tick; nothing is stamped, and the next tick asks again.`.replace(
          /\s+/g,
          ' ',
        ),
      );
      return EMPTY_SWEEP;
    }
    const withQuarantine = availability === 'present';
    if (!withQuarantine) {
      // LOUD, because the consequence is the opposite of the usual one: rows
      // the reconciliation pass could not settle are reminded about this tick
      // exactly as they were before #2212. That is the prior behaviour rather
      // than a new harm — and far better than suppressing every reminder on
      // every chain — but it is not what this build believes it is doing.
      //
      // This branch is now reached ONLY on a definite absence — the probe
      // answered and the table was not there, which is the deploy window
      // #2214 describes. An unanswerable probe returns above.
      console.warn(
        `[calendarNotifications] chain ${chainId}: loan_reconcile_quarantine ` +
          `is missing (migration 0049 not applied to this database). Reminders ` +
          `are NOT being withheld for unsettled loans this tick. Apply the ` +
          `migration; no redeploy is needed.`,
      );
    }
    const windowClock = chainNowSec === null ? nowSec : Math.min(nowSec, chainNowSec);
    // #3525 — the outage window the chain pass stored this pass (null =
    // unknown), read once: the window select and the planner both use it.
    const outage = (await readOutageWindowSnapshot(db, chainId))?.window ?? null;
    // The most an outage can move a grace end later: the floor reaches back by it.
    const outageShift =
      outage !== null && outage.windowEnd > outage.downAt
        ? Number(outage.windowEnd - outage.downAt)
        : 0;
    const res = await db
      .prepare(
        calendarWindowSql(
          graceCaseSql(graceBuckets),
          withQuarantine,
          pauseCreditSql(pauseLog),
          outage,
        ),
      )
      .bind(
        chainId,
        // The look-back floor and the expiry leg run on the EARLIER of the
        // two clocks (#2479 r2 `4267041963`): grace_ended's week is judged on
        // chain time, so on a chain whose settled head lags wall time a
        // wall-clock expiry would age a loan out before its chain-clock
        // window opened — and no later tick would select it again.
        // The floor is on the ORIGINAL due date, so it reaches back by the
        // most any loan can have been credited (#2808).
        windowClock -
          maxGraceSeconds(graceBuckets) -
          GRACE_ENDED_WINDOW_SECONDS -
          totalPaused -
          outageShift,
        nowSec + 7 * DAY,
        // The exact upper bound, on the effective due date.
        nowSec + 7 * DAY,
        windowClock,
        // Suppression-probe binds (r5/r6), in SQL text order: the three
        // comparisons that pick the borrower probe's current-stage kind
        // (grace_ended on the chain clock, the other two on `now`), the
        // grace-stage check guarding the lender-key leg, then the lender
        // probe's own three. The keys' chain/loan/maturity segments concat
        // the row's own INTEGER columns — a BOUND number can arrive as REAL
        // (driver-dependent) and render '84532.0', silently missing every
        // stored key.
        chainNowSec, nowSec, nowSec,
        nowSec,
        chainNowSec, nowSec, nowSec,
      )
      .all<CalendarLoanRow>();
    const loans = res.results ?? [];
    if (loans.length === SWEEP_LIMIT) {
      // Fail-loud, not silent: the window is saturated; the urgent
      // prefix was served, the far-out tail waits for later ticks.
      console.warn(
        `[calendarNotifications] sweep hit LIMIT ${SWEEP_LIMIT} on chain ${chainId} — far-out T-7d tail deferred to later ticks`,
      );
    }
    if (loans.length === 0) return EMPTY_SWEEP;
    // Withheld AFTER the window select, which is deliberate: these rows are
    // a handful at most, and excluding them in SQL would mean threading a
    // variable-length bind list through `calendarWindowSql` for a filter
    // that changes nothing about which rows the window finds.
    const eligible = excludeLoanIds.size === 0
      ? loans
      : loans.filter((l) => !excludeLoanIds.has(l.loan_id));
    if (eligible.length !== loans.length) {
      const held = loans.filter((l) => excludeLoanIds.has(l.loan_id)).map((l) => l.loan_id);
      console.warn(
        `[calendarNotifications] chain ${chainId}: withholding reminders for ` +
          `loan(s) ${held.join(', ')} — this tick could not establish their ` +
          `state against the chain, and a reminder is never retracted. Every ` +
          `other loan in the window is unaffected.`,
      );
    }
    if (eligible.length === 0) return EMPTY_SWEEP;
    const rows = planCalendarRows(
      chainId,
      eligible,
      nowSec,
      headBlock,
      graceBuckets,
      chainNowSec,
      pauseLog,
      // #3525 — the window the chain pass stored this pass (null = unknown).
      outage,
    );
    if (rows.length === 0) return EMPTY_SWEEP;
    const inserted = await insertNotificationRows(db, rows);
    if (inserted === 0) return EMPTY_SWEEP; // pure re-tick — nothing new
    return {
      inserted,
      loanIds: [...new Set(rows.map((r) => r.loanId).filter((id): id is number => id !== null))],
    };
  } catch (err) {
    console.error('[calendarNotifications] sweep failed', redactedError(err));
    return EMPTY_SWEEP;
  }
}
