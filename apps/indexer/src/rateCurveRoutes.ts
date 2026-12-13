/**
 * #3751 — the public rate curve: the hourly pass that writes its daily
 * history, and the two public reads.
 *
 *   GET /rates/curve?chainId=&asset=0x..
 *   GET /rates/curve/history?chainId=&asset=0x..&days=30&range=90d|365d
 *
 * Each response carries TWO halves, labelled apart and never blended:
 *
 *   reference  the outside-source term average the rate reference reports
 *              (`termAverage(asset, term)`, TermAverageAndLinkGuardsDesign.md
 *              §6.2), read by the same hourly pass at one settled block
 *              (`rateReferenceRead.ts`). A day's row keeps that day's latest
 *              reading; what the pass could not read is a state, never a
 *              figure (`RATE_REFERENCE_STATES`).
 *   ownLoans   the platform's own repaid loans under the §8 rule
 *              (`rateCurve.ts`), with every setting it was built under.
 *
 * Every figure is an observed average of what happened, never advice, a
 * forecast or an offer; `notice` says so, and the page repeats it.
 *
 * The reads are public and keyless, behind a per-IP budget
 * (`RATE_CURVE_RATELIMIT`, fails closed like every limiter here) and a
 * short cache. They read only the stored daily rows, so a request costs one
 * D1 query whatever the asset's history.
 */
import { getChainConfigs, type Env } from './env';
import type { Address } from 'viem';
import { createChainClient, type Cost } from './subrequestBudget';
import { REFERENCE_READ_COST, readReference, type ReferenceReading } from './rateReferenceRead';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import { chainNotServed, requestedChainId } from './servedChain';
import { NO_CROSS_MEAN, NO_VALUE_TOTAL, ONE_ADDRESS_RULE } from './figureRules';
import {
  RATE_CURVE_NOTICE,
  RATE_CURVE_OWN_LOANS_SOURCE,
  RATE_CURVE_REFERENCE_SOURCE,
  RATE_REFERENCE_NOT_PUBLISHED,
  RATE_REFERENCE_STATES,
  type RateCurveAnswerWire,
  type RateCurveHistoryAnswerWire,
  type RateCurveOwnFigure,
  type RateCurveOwnState,
  type RateCurveReferenceFigure,
  type RateCurveRuleWire,
} from '@vaipakam/lib/rateCurveAnswer';
import {
  CURVE_TERMS,
  MAX_LOOKBACK_DAYS,
  OWN_LOANS_RULE,
  LOAN_STATUS_REPAID,
  PAID_INTEREST_FIELDS,
  REPAID_EDGE_KIND,
  TERM_RANGES,
  WITHHELD_REASONS,
  lookbackDays,
  ownLoansCurve,
  paidInterestOf,
  repaidAtOf,
  type CurveLoanRow,
  type CurveTerm,
  type OwnTermFigure,
  type PaidInterestEvent,
} from './rateCurve';

const DAY = 86_400;

/** What the pass writes per run: today and yesterday always (yesterday at
 *  its own end, so the day's final figure replaces the last hourly one),
 *  and up to this many missing earlier days, newest first. */
export const BACKFILL_DAYS_PER_RUN = 7;
/** How far back the pass fills history. */
export const HISTORY_DAYS = 365;
/** Row caps on the pass's two scans. Past a cap the oldest rows are the
 *  ones left out, and the points whose look-back reaches them are withheld
 *  as `history-incomplete` rather than computed from part of it. */
export const LOAN_SCAN_CAP = 20_000;
export const EVENT_SCAN_CAP = 40_000;

/** The pass's D1 statements per chain: existing days, loans, events, the
 *  own-loans write, and at most three for the reference reading (the
 *  carry-forward and two writes). */
export const RATE_CURVE_D1_PER_CHAIN = 7;

/** The reference half's state when the Diamond names no rate reference, and
 *  the notice key every response carries. Both live in the shared answer
 *  shape (`@vaipakam/lib/rateCurveAnswer`), which every reader parses with. */
export const REFERENCE_NOT_PUBLISHED = RATE_REFERENCE_NOT_PUBLISHED;
export const CURVE_NOTICE = RATE_CURVE_NOTICE;

interface CurveRow {
  asset: string;
  term_days: number;
  day: number;
  own_state: string;
  own_reason: string | null;
  own_p25_bps: number | null;
  own_median_bps: number | null;
  own_p75_bps: number | null;
  own_loans: number;
  own_lenders: number;
  own_borrowers: number;
  own_one_address: number;
  own_parties_unknown: number;
  ref_state: string;
  ref_value_bps: number | null;
  ref_a24_bps: number | null;
  ref_a90_bps: number | null;
  ref_weight_bps: number | null;
  ref_long_bps: number | null;
  ref_long_window_days: number | null;
  ref_unusual: string | null;
  ref_read_at: number | null;
  ref_block: number | null;
  computed_at: number;
}

/** The days one run computes, as (day number, as-of seconds). */
export function daysToCompute(now: number, existing: Set<number>): { day: number; asOf: number }[] {
  const today = Math.floor(now / DAY);
  const out = [
    { day: today, asOf: now },
    { day: today - 1, asOf: today * DAY - 1 },
  ];
  let added = 0;
  for (let d = today - 2; d > today - HISTORY_DAYS && added < BACKFILL_DAYS_PER_RUN; d--) {
    if (!existing.has(d)) {
      out.push({ day: d, asOf: (d + 1) * DAY - 1 });
      added++;
    }
  }
  return out;
}

interface LoanScanRow extends CurveLoanRow {
  lending_asset: string;
}

/**
 * Recompute the curve's daily rows for one chain. Four D1 statements; the
 * write is ONE statement whatever the row count (`json_each` over a bound
 * JSON array), so the pass's cost does not grow with assets or days.
 */
export async function refreshRateCurveForChain(
  db: D1Database,
  chainId: number,
  now: number,
): Promise<{ rows: number; days: number }> {
  const today = Math.floor(now / DAY);
  const existingRes = await db
    .prepare('SELECT DISTINCT day FROM rate_curve_daily WHERE chain_id = ? AND day > ?')
    .bind(chainId, today - HISTORY_DAYS)
    .all<{ day: number }>();
  const existing = new Set((existingRes.results ?? []).map((r) => r.day));
  const days = daysToCompute(now, existing);
  const earliestAsOf = Math.min(...days.map((d) => d.asOf));
  const since = earliestAsOf - MAX_LOOKBACK_DAYS * DAY;

  // Market fills only, the same row scope the candles use: ERC-20 legs, no
  // lender-sale vehicle. Placement and the close by repayment are judged
  // per loan in `classifyLoan`, so a loan's history counts on the days it
  // qualified. The row's status is not read (see `repaidAtOf`).
  const loanRes = await db
    .prepare(
      `SELECT loan_id, lender, borrower, start_at,
              init_rate_bps, init_duration_days, init_terms_unbacked, lending_asset,
              init_lender, init_borrower,
              -- The opening event's rate-link flag, through the same
              -- indexed probe reverifyInitTerms uses (0058): 1 linked,
              -- 0 not (an event from before links counts as 0), NULL when
              -- the event is not held.
              (SELECT CASE WHEN json_extract(ae.args_json, '$.details.rateFromLink') = 1 THEN 1 ELSE 0 END
                 FROM activity_events ae
                WHERE ae.chain_id = loans.chain_id
                  AND ae.kind = 'LoanInitiatedDetails'
                  AND CAST(json_extract(ae.args_json, '$.loanId') AS INTEGER) = loans.loan_id
                LIMIT 1) AS init_rate_from_link
         FROM loans
        WHERE chain_id = ? AND start_at >= ? AND is_sale_vehicle = 0
          AND asset_type = 0 AND collateral_asset_type = 0
        ORDER BY start_at DESC, loan_id DESC
        LIMIT ?`,
    )
    .bind(chainId, since, LOAN_SCAN_CAP + 1)
    .all<LoanScanRow>();
  let loans = loanRes.results ?? [];
  let coveredFrom = Number.NEGATIVE_INFINITY;
  if (loans.length > LOAN_SCAN_CAP) {
    loans = loans.slice(0, LOAN_SCAN_CAP);
    coveredFrom = loans[loans.length - 1].start_at;
  }

  // One scan for both event sets: the interest payments (the weight) and
  // each loan's status edge to Repaid (its close by repayment), so the
  // pass's statement count does not grow.
  const kinds = Object.keys(PAID_INTEREST_FIELDS);
  const eventRes = await db
    .prepare(
      `SELECT loan_id, kind, args_json, block_at
         FROM activity_events
        WHERE chain_id = ?
          AND (kind IN (${kinds.map(() => '?').join(', ')})
               OR (kind = ? AND json_valid(args_json)
                   AND CAST(json_extract(args_json, '$.to') AS INTEGER) = ?))
          AND block_at >= ? AND loan_id IS NOT NULL
        ORDER BY block_number DESC, log_index DESC
        LIMIT ?`,
    )
    .bind(chainId, ...kinds, REPAID_EDGE_KIND, LOAN_STATUS_REPAID, since, EVENT_SCAN_CAP + 1)
    .all<PaidInterestEvent>();
  let events = eventRes.results ?? [];
  if (events.length > EVENT_SCAN_CAP) {
    events = events.slice(0, EVENT_SCAN_CAP);
    // A payment and a status edge always follow their loan's start, so a
    // loan that started after the oldest retained event has every one of
    // its events in the scan.
    const oldest = events[events.length - 1].block_at ?? Number.POSITIVE_INFINITY;
    coveredFrom = Math.max(coveredFrom, oldest);
  }

  const byAsset = new Map<string, LoanScanRow[]>();
  for (const l of loans) {
    const a = l.lending_asset.toLowerCase();
    const list = byAsset.get(a) ?? [];
    list.push(l);
    byAsset.set(a, list);
  }

  const repaidAt = repaidAtOf(events);
  const rows: unknown[] = [];
  for (const { day, asOf } of days) {
    const paid = paidInterestOf(events, asOf);
    for (const [asset, assetLoans] of byAsset) {
      for (const f of ownLoansCurve(assetLoans, paid, repaidAt, asOf, coveredFrom)) {
        rows.push(curveRowJson(chainId, asset, day, f, now));
      }
    }
  }
  if (rows.length === 0) return { rows: 0, days: days.length };

  await db
    .prepare(
      `INSERT INTO rate_curve_daily
         (chain_id, asset, term_days, day, own_state, own_reason,
          own_p25_bps, own_median_bps, own_p75_bps,
          own_loans, own_lenders, own_borrowers, own_one_address, own_parties_unknown,
          ref_state, computed_at)
       SELECT json_extract(value, '$.c'), json_extract(value, '$.a'),
              json_extract(value, '$.t'), json_extract(value, '$.d'),
              json_extract(value, '$.s'), json_extract(value, '$.r'),
              json_extract(value, '$.p25'), json_extract(value, '$.p50'),
              json_extract(value, '$.p75'), json_extract(value, '$.n'),
              json_extract(value, '$.l'), json_extract(value, '$.b'),
              json_extract(value, '$.o1'), json_extract(value, '$.pu'),
              json_extract(value, '$.rs'), json_extract(value, '$.at')
         FROM json_each(?)
        -- WHERE true: SQLite reads ON CONFLICT after a bare SELECT's FROM
        -- as a join constraint; the WHERE ends the SELECT (its documented
        -- parsing-ambiguity rule for upserts).
        WHERE true
       ON CONFLICT (chain_id, asset, term_days, day) DO UPDATE SET
         own_state = excluded.own_state, own_reason = excluded.own_reason,
         own_p25_bps = excluded.own_p25_bps, own_median_bps = excluded.own_median_bps,
         own_p75_bps = excluded.own_p75_bps, own_loans = excluded.own_loans,
         own_lenders = excluded.own_lenders, own_borrowers = excluded.own_borrowers,
         own_one_address = excluded.own_one_address,
         own_parties_unknown = excluded.own_parties_unknown,
         -- The reference half is the reading's (recordReferenceReading);
         -- a new row starts as not-recorded until a reading lands on it.
         computed_at = excluded.computed_at`,
    )
    .bind(JSON.stringify(rows))
    .run();
  return { rows: rows.length, days: days.length };
}

function curveRowJson(chainId: number, asset: string, day: number, f: OwnTermFigure, now: number) {
  return {
    c: chainId,
    a: asset,
    t: f.days,
    d: day,
    s: f.state,
    r: f.reason,
    p25: f.p25Bps,
    p50: f.medianBps,
    p75: f.p75Bps,
    n: f.loans,
    l: f.lenders,
    b: f.borrowers,
    o1: f.oneAddress,
    pu: f.openingPartiesUnknown,
    rs: RATE_REFERENCE_STATES.notRecorded,
    at: now,
  };
}

/**
 * Store one reference reading on its day's rows. At most two statements.
 *
 *   read           every read asset's five points are upserted (a row the
 *                  own-loans half has not written is created with its own
 *                  half `not-computed`); every other row of the day says
 *                  `no-series` (the reference follows no such asset, known
 *                  only when every series was listed) or `unread` (it does,
 *                  past the reading's asset cap, or the listing was not
 *                  whole).
 *   not-published  the day's rows say so and carry no figure.
 *   unread         the day's rows that hold no reading yet say `unread`; a
 *                  row holding an earlier reading of the same day keeps it,
 *                  with its own read time.
 */
export async function recordReferenceReading(
  db: D1Database,
  chainId: number,
  reading: ReferenceReading,
  now: number,
): Promise<number> {
  const today = Math.floor(now / DAY);
  // Carry forward: an asset whose reference half last stood as a reading
  // (or as unread) gets this day's rows too, so the states below reach it.
  // Without them an asset with no loans keeps its last day's figure as its
  // latest answer after the reference stops following it, or is removed.
  // A row that stood as no-series or not-published is not carried: its
  // last day already says so.
  await db
    .prepare(
      `INSERT INTO rate_curve_daily (chain_id, asset, term_days, day, own_state, ref_state, computed_at)
       SELECT chain_id, asset, term_days, ?, 'not-computed', 'not-recorded', ?
         FROM rate_curve_daily
        WHERE chain_id = ?
          AND day = (SELECT MAX(day) FROM rate_curve_daily WHERE chain_id = ? AND day < ?)
          AND ref_state IN (?, ?, ?)
       ON CONFLICT (chain_id, asset, term_days, day) DO NOTHING`,
    )
    .bind(
      reading.kind === 'read' ? reading.day : today,
      now,
      chainId,
      chainId,
      reading.kind === 'read' ? reading.day : today,
      RATE_REFERENCE_STATES.available,
      RATE_REFERENCE_STATES.unavailable,
      RATE_REFERENCE_STATES.unread,
    )
    .run();
  if (reading.kind === 'not-published') {
    await db
      .prepare(
        `UPDATE rate_curve_daily
            SET ref_state = ?, ref_value_bps = NULL, ref_a24_bps = NULL, ref_a90_bps = NULL,
                ref_weight_bps = NULL, ref_long_bps = NULL, ref_long_window_days = NULL,
                ref_unusual = NULL, ref_read_at = NULL, ref_block = NULL
          WHERE chain_id = ? AND day = ?`,
      )
      .bind(RATE_REFERENCE_STATES.notPublished, chainId, today)
      .run();
    return 0;
  }
  if (reading.kind === 'unread') {
    await db
      .prepare('UPDATE rate_curve_daily SET ref_state = ? WHERE chain_id = ? AND day = ? AND ref_state = ?')
      .bind(RATE_REFERENCE_STATES.unread, chainId, today, RATE_REFERENCE_STATES.notRecorded)
      .run();
    return 0;
  }
  const readAssets = reading.assets.map((a) => a.asset);
  await db
    .prepare(
      `UPDATE rate_curve_daily
          SET ref_state = CASE WHEN asset IN (SELECT value FROM json_each(?)) THEN ? ELSE ? END,
              ref_value_bps = NULL, ref_a24_bps = NULL, ref_a90_bps = NULL,
              ref_weight_bps = NULL, ref_long_bps = NULL, ref_long_window_days = NULL,
              ref_unusual = NULL, ref_read_at = ?, ref_block = ?,
              computed_at = MAX(computed_at, ?)
        WHERE chain_id = ? AND day = ? AND asset NOT IN (SELECT value FROM json_each(?))`,
    )
    .bind(
      JSON.stringify(reading.seriesAssets),
      RATE_REFERENCE_STATES.unread,
      // `no-series` only when the listing was whole; otherwise the asset may
      // have a series the reading did not reach.
      reading.seriesComplete ? RATE_REFERENCE_STATES.noSeries : RATE_REFERENCE_STATES.unread,
      reading.readAt,
      reading.block,
      now,
      chainId,
      reading.day,
      JSON.stringify(readAssets),
    )
    .run();
  const rows = reading.assets.flatMap((a) =>
    a.terms.map((t) => ({
      c: chainId,
      a: a.asset,
      t: t.days,
      d: reading.day,
      s: t.available ? RATE_REFERENCE_STATES.available : RATE_REFERENCE_STATES.unavailable,
      v: t.valueBps,
      d24: t.a24Bps,
      d90: t.a90Bps,
      w: t.weightBps,
      lb: t.longBps,
      lw: t.longWindowDays,
      u: a.unusual,
      ra: reading.readAt,
      bk: reading.block,
      at: now,
    })),
  );
  if (rows.length === 0) return 0;
  await db
    .prepare(
      `INSERT INTO rate_curve_daily
         (chain_id, asset, term_days, day, own_state,
          ref_state, ref_value_bps, ref_a24_bps, ref_a90_bps, ref_weight_bps,
          ref_long_bps, ref_long_window_days, ref_unusual, ref_read_at, ref_block, computed_at)
       SELECT json_extract(value, '$.c'), json_extract(value, '$.a'),
              json_extract(value, '$.t'), json_extract(value, '$.d'), 'not-computed',
              json_extract(value, '$.s'), json_extract(value, '$.v'),
              json_extract(value, '$.d24'), json_extract(value, '$.d90'),
              json_extract(value, '$.w'), json_extract(value, '$.lb'),
              json_extract(value, '$.lw'), json_extract(value, '$.u'),
              json_extract(value, '$.ra'), json_extract(value, '$.bk'),
              json_extract(value, '$.at')
         FROM json_each(?)
        WHERE true
       ON CONFLICT (chain_id, asset, term_days, day) DO UPDATE SET
         ref_state = excluded.ref_state, ref_value_bps = excluded.ref_value_bps,
         ref_a24_bps = excluded.ref_a24_bps, ref_a90_bps = excluded.ref_a90_bps,
         ref_weight_bps = excluded.ref_weight_bps, ref_long_bps = excluded.ref_long_bps,
         ref_long_window_days = excluded.ref_long_window_days, ref_unusual = excluded.ref_unusual,
         ref_read_at = excluded.ref_read_at, ref_block = excluded.ref_block,
         -- The row's last write, by either half: the answer's asOf. The
         -- reference half states its own read time beside it (readAt).
         computed_at = MAX(rate_curve_daily.computed_at, excluded.computed_at)`,
    )
    .bind(JSON.stringify(rows))
    .run();
  return rows.length;
}

/** The pass over every served chain; one chain's failure never stops the
 *  next. The own-loans half is written first, so the reading lands on the
 *  day's rows; the reading's external reads are asked of the live budget
 *  (`affordsRead`) before they are sent, and a skipped reading leaves the
 *  day's earlier reading, or `not-recorded`, in place. */
export async function refreshRateCurve(
  env: Env,
  chainIds: readonly number[],
  now: number,
  affordsRead: (cost: Cost) => boolean,
): Promise<void> {
  const chains = new Map(getChainConfigs(env).map((c) => [c.id, c]));
  for (const chainId of chainIds) {
    try {
      const r = await refreshRateCurveForChain(env.DB, chainId, now);
      console.log(`[rateCurve] chain ${chainId}: ${r.rows} rows over ${r.days} days`);
    } catch (err) {
      console.error(`[rateCurve] chain ${chainId} failed`, redactedError(err));
    }
    const chain = chains.get(chainId);
    if (!chain?.rpc || !chain.diamond) continue;
    if (!affordsRead(REFERENCE_READ_COST)) {
      console.warn(`[rateCurve] chain ${chainId}: too little allowance left for the reference reading this hour`);
      continue;
    }
    try {
      const client = createChainClient(chain.rpc, env.fetchFn, { timeout: 10_000, retryCount: 0 });
      const reading = await readReference(client, chainId, chain.diamond as Address);
      const n = await recordReferenceReading(env.DB, chainId, reading, now);
      console.log(
        `[rateCurve] chain ${chainId}: reference ${reading.kind}` +
          (reading.kind === 'read' ? ` (${n} rows, ${reading.assets.length} of ${reading.seriesAssets.length} assets)` : ` (${reading.why})`),
      );
    } catch (err) {
      console.error(`[rateCurve] chain ${chainId} reference reading failed`, redactedError(err));
    }
  }
}

// ─── Reads ───────────────────────────────────────────────────────────

function json(body: unknown, status = 200, cache = 'public, max-age=300'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': cache,
    },
  });
}

export function handleRateCurvePreflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    },
  });
}

/** The rule as a response states it: every setting, each point's duration
 *  range and look-back, and what is counted. Typed against the shared
 *  answer shape; a new list belongs in `RATE_CURVE_RULE_LISTS` there, and
 *  a new setting must be a scalar (the reader refuses anything else). */
export function ruleStatement() {
  const rule = {
    ...OWN_LOANS_RULE,
    provisional: true,
    excludes: [
      'open-loans',
      'defaulted-or-liquidated-loans',
      'linked-rate-loans',
      'opening-event-not-held',
      'one-address-at-opening',
      'opening-parties-unknown',
      'unconfirmed-terms',
      'lender-sale-vehicles',
      'nft-legs',
      'loans-younger-than-min-age',
    ],
    // The counting rule every public figure states (#3879, figureRules.ts).
    oneAddressRule: ONE_ADDRESS_RULE,
    amounts: NO_VALUE_TOTAL,
    rates: NO_CROSS_MEAN,
    interestSources: Object.keys(PAID_INTEREST_FIELDS),
    interestNotYetCounted: ['refinance-payoff', 'swap-to-repay', 'partial-repayment'],
    // Why a point may be withheld; a withheld point carries one of these.
    withheldReasons: WITHHELD_REASONS,
    points: CURVE_TERMS.map((days) => ({
      days,
      termRange: TERM_RANGES[days],
      lookbackDays: lookbackDays(days),
    })),
  };
  return rule satisfies RateCurveRuleWire;
}

function ownOf(r: CurveRow): RateCurveOwnFigure {
  if (r.own_state === 'not-computed') {
    // A row only the reference reading has written: nothing was counted.
    return {
      state: 'not-computed',
      reason: null,
      p25Bps: null,
      medianBps: null,
      p75Bps: null,
      loans: 0,
      lenders: 0,
      borrowers: 0,
      leftOut: null,
    };
  }
  return {
    // The pass writes only the shared states (`curveRowJson`).
    state: r.own_state as RateCurveOwnState,
    reason: r.own_reason,
    p25Bps: r.own_p25_bps,
    medianBps: r.own_median_bps,
    p75Bps: r.own_p75_bps,
    loans: r.own_loans,
    lenders: r.own_lenders,
    borrowers: r.own_borrowers,
    leftOut: { oneAddress: r.own_one_address, openingPartiesUnknown: r.own_parties_unknown },
  };
}

function referenceOf(r: CurveRow): RateCurveReferenceFigure {
  return {
    state: r.ref_state,
    valueBps: r.ref_value_bps,
    a24Bps: r.ref_a24_bps,
    a90Bps: r.ref_a90_bps,
    weightBps: r.ref_weight_bps,
    longBps: r.ref_long_bps,
    longWindowDays: r.ref_long_window_days,
    // The pass writes only the shared names (rateReferenceRead.ts).
    unusual: r.ref_unusual as RateCurveReferenceFigure['unusual'],
    readAt: r.ref_read_at,
    block: r.ref_block,
  };
}

/** A point the pass has no row for: no reading was recorded for it. */
const NO_REFERENCE_READING: RateCurveReferenceFigure = {
  state: RATE_REFERENCE_STATES.notRecorded,
  valueBps: null,
  a24Bps: null,
  a90Bps: null,
  weightBps: null,
  longBps: null,
  longWindowDays: null,
  unusual: null,
  readAt: null,
  block: null,
};

const ASSET_RE = /^0x[0-9a-fA-F]{40}$/;

/** The common front of both reads: the rate limit and the asset. Each
 *  read checks its own parameters, then the served chain (a malformed
 *  request is a 400 whatever the chain, servedChain.ts). */
async function curveRequest(
  req: Request,
  env: Env,
): Promise<{ chainId: number; asset: string; url: URL } | Response> {
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.RATE_CURVE_RATELIMIT));
  if (refusal) return json({ error: refusal.error }, refusal.status, 'no-store');
  const url = new URL(req.url);
  const raw = url.searchParams.get('asset');
  if (!raw || !ASSET_RE.test(raw)) return json({ error: 'bad-asset' }, 400);
  return { chainId: requestedChainId(url), asset: raw.toLowerCase(), url };
}

/** GET /rates/curve — the latest day's curve for one asset. */
export async function handleRateCurve(req: Request, env: Env): Promise<Response> {
  const front = await curveRequest(req, env);
  if (front instanceof Response) return front;
  const { chainId, asset } = front;
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    const res = await env.DB.prepare(
      `SELECT * FROM rate_curve_daily
        WHERE chain_id = ?1 AND asset = ?2
          AND day = (SELECT MAX(day) FROM rate_curve_daily WHERE chain_id = ?1 AND asset = ?2)
        ORDER BY term_days`,
    )
      .bind(chainId, asset)
      .all<CurveRow>();
    const rows = res.results ?? [];
    const byTerm = new Map(rows.map((r) => [r.term_days, r]));
    const answer: RateCurveAnswerWire = {
      chainId,
      asset,
      notice: CURVE_NOTICE,
      // False when the pass has never written this asset: no loan of it is
      // in any look-back, or the pass has not run since it appeared.
      computed: rows.length > 0,
      day: rows[0]?.day ?? null,
      asOf: rows.length ? Math.max(...rows.map((r) => r.computed_at)) : null,
      reference: {
        source: RATE_CURVE_REFERENCE_SOURCE,
        terms: CURVE_TERMS.map((days) => {
          const r = byTerm.get(days);
          return r
            ? { days, ...referenceOf(r) }
            : { days, ...NO_REFERENCE_READING };
        }),
      },
      ownLoans: {
        source: RATE_CURVE_OWN_LOANS_SOURCE,
        rule: ruleStatement(),
        terms: CURVE_TERMS.map((days: CurveTerm) => {
          const r = byTerm.get(days);
          const range = { days, termRange: TERM_RANGES[days], lookbackDays: lookbackDays(days) };
          return r
            ? { ...range, ...ownOf(r) }
            : {
                ...range,
                state: 'not-computed',
                reason: null,
                p25Bps: null,
                medianBps: null,
                p75Bps: null,
                loans: 0,
                lenders: 0,
                borrowers: 0,
                leftOut: null,
              };
        }),
      },
    };
    return json(answer);
  } catch (err) {
    console.error('[rateCurve] curve read failed', redactedError(err));
    return json({ error: 'rate-curve-failed' }, 500, 'no-store');
  }
}

/** Allowed history ranges, in days. Null-prototype (raw query keys). */
const HISTORY_RANGES: Readonly<Record<string, number>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, number>, { '30d': 30, '90d': 90, '365d': 365 }),
);

/** GET /rates/curve/history — one point's daily rows, both halves. */
export async function handleRateCurveHistory(req: Request, env: Env): Promise<Response> {
  const front = await curveRequest(req, env);
  if (front instanceof Response) return front;
  const { chainId, asset, url } = front;
  const days = Number(url.searchParams.get('days') ?? '30');
  if (!(CURVE_TERMS as readonly number[]).includes(days)) return json({ error: 'bad-days' }, 400);
  const rangeRaw = url.searchParams.get('range') ?? '90d';
  if (!Object.hasOwn(HISTORY_RANGES, rangeRaw)) return json({ error: 'bad-range' }, 400);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  const since = Math.floor(Date.now() / 1000 / DAY) - HISTORY_RANGES[rangeRaw];
  try {
    const res = await env.DB.prepare(
      `SELECT * FROM rate_curve_daily
        WHERE chain_id = ? AND asset = ? AND term_days = ? AND day > ?
        ORDER BY day`,
    )
      .bind(chainId, asset, days, since)
      .all<CurveRow>();
    const answer: RateCurveHistoryAnswerWire = {
      chainId,
      asset,
      days,
      termRange: TERM_RANGES[days as CurveTerm],
      lookbackDays: lookbackDays(days as CurveTerm),
      notice: CURVE_NOTICE,
      rule: ruleStatement(),
      // Only days the pass has written; a gap is a day it has not filled
      // yet, never a zero.
      rows: (res.results ?? []).map((r) => ({
        day: r.day,
        reference: referenceOf(r),
        ownLoans: ownOf(r),
      })),
    };
    return json(answer);
  } catch (err) {
    console.error('[rateCurve] history read failed', redactedError(err));
    return json({ error: 'rate-curve-history-failed' }, 500, 'no-store');
  }
}
