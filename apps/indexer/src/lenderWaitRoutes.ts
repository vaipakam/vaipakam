/**
 * #4145 part 1 — how long lender offers took to fill, per pair: the hourly
 * pass that writes the daily figure and the public read.
 *
 *   GET /lenders/wait?chainId=&lendingAsset=0x..&collateralAsset=0x..
 *
 * The rule is `lenderWait.ts`; the answer's shape is
 * `@vaipakam/lib/lenderWaitAnswer`, which every reader parses with. Past facts
 * only: the answer never forecasts, ranks or recommends a pair, and a page
 * shows it only where the lender already is.
 *
 * The pass writes TODAY's row on every run (the figure as of the index's time
 * at that run) and
 * leaves earlier days as their last run wrote them, so a day's row is the
 * figure as it stood at the end of that day. It reads every lender offer
 * posted in the longest window in a bounded number of statements whatever
 * the pair count, and writes in one statement (`json_each`).
 *
 * The read is one indexed query. A network whose index or pass is behind is
 * answered `indexer-behind` with no figure, never with a stale one as if it
 * were current. "Behind" is the ingest's own caught-up time watermark
 * (`ingested-before-time`, stamped only when a scan reaches the head) and a
 * signed-book reorg rebuild still pending, never the scan cursor's write
 * time, which moves on a partial scan too.
 *
 * The index has not always kept every cancelled offer: before #4145 it
 * dropped one cancelled longer ago than its retention. The first pass on a
 * network records the earliest time from which it holds every lender offer
 * (`lender-wait-history-from`), and a window reaching before it is answered
 * `history-incomplete`, with no counts and no figure.
 */
import { signedOfferCurrentSql } from '@vaipakam/lib/offerTermSql';
import { signedOfferEndsAt } from '@vaipakam/lib/signedOfferEnd';
import { type Env } from './env';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import {
  LENDER_WAIT_NOTICE,
  LENDER_WAIT_WINDOWS,
  type LenderWaitAnswer,
  type LenderWaitRule,
  type LenderWaitWindow,
} from '@vaipakam/lib/lenderWaitAnswer';
import { BASKET_NOT_A_PAIR, isBasketCollateral, pairCollateralSql } from './pairScope';
import { chainNotServed, requestedChainId } from './servedChain';
import { INGESTED_BEFORE_TIME_KIND } from './rewardLoopLedger';
import { DAY, MIN_POSTED, WAIT_WINDOWS, waitFigures, type WaitFigure, type WaitOffer } from './lenderWait';

/** Row caps on the pass's scans. Past a cap the pass writes nothing for the
 *  chain that run (a figure from part of the window would be a wrong one)
 *  and says so in its log. */
export const OFFER_SCAN_CAP = 20_000;
export const LOAN_SCAN_CAP = 40_000;
export const FILL_EVENT_SCAN_CAP = 20_000;

/** The pass's D1 statements per chain: the gate batch (history marker
 *  insert, ingest watermark, pending reorg rebuild, history marker read),
 *  book offers, signed offers, loans, fill events, and the write batch
 *  (delete, insert). */
export const LENDER_WAIT_D1_PER_CHAIN = 10;

/** The index is behind when its caught-up time watermark is older than this. */
export const INDEX_STALE_AFTER_SEC = 30 * 60;
/** The pass is behind when its newest row is older than this. */
export const PASS_STALE_AFTER_SEC = 3 * 3600;

/** The fill events read: the signed book's two, and the on-chain match,
 *  whose loan records the BORROWER offer, so a matched lender offer's fill
 *  is found only from this event. */
const FILL_KINDS = ['SignedOfferFilled', 'SignedOfferMatched', 'OfferMatched'] as const;

/** The marker recording from when the index holds every lender offer. */
export const HISTORY_FROM_KIND = 'lender-wait-history-from';

/** The rule as every answer states it. */
export const LENDER_WAIT_RULE: LenderWaitRule = {
  minPosted: MIN_POSTED,
  counts: 'offers-posted-in-window',
  quantile: 'nearest-rank',
  excludes: [
    'offers-made-at-fill',
    'first-fill-by-posting-wallet',
    // #4810 — a reserved signed order that ended before it opened to everyone.
    'signed-offers-ended-before-open',
    'sale-offset-and-refinance-offers',
    'non-erc20-legs',
  ],
  books: ['on-chain-offers', 'signed-offers'],
};

const ZERO = '0x0000000000000000000000000000000000000000';
const lc = (v: string | null | undefined) => (v ? v.toLowerCase() : null);

interface BookOfferRow {
  offer_id: number;
  creator: string;
  lending_asset: string;
  collateral_asset: string;
  created_at: number;
  first_seen_at: number;
  first_seen_block: number;
  cancelled_at: number | null;
  expires_at: number;
}

interface SignedOfferRow {
  order_hash: string;
  signer: string;
  lending_asset: string;
  collateral_asset: string;
  created_at: number;
  status: string;
  /** When it ended on chain, unix seconds; NULL while active (0166). */
  ended_at: number | null;
  expires_at: number;
  deadline: number;
  /** #4810 — when it opens to everyone (0 = from posting, NULL = never). */
  public_from: number | null;
}

interface LoanRow {
  loan_id: number;
  offer_id: number;
  start_at: number;
  start_block: number;
  borrower: string;
  init_borrower: string | null;
}

interface FillEventRow {
  kind: string;
  args_json: string;
  block_at: number | null;
}

/**
 * The posted lender offers of one chain whose posting time is after `since`,
 * as the rule reads them. Returns null when no figure can be stated: a scan hit
 * its cap, or an ended signed order does not say when it ended (guessing would
 * count it as having been in the market, or not, on no evidence).
 */
export async function readWaitOffers(db: D1Database, chainId: number, since: number): Promise<WaitOffer[] | null> {
  // Lender offers (offer_type 0) with ERC-20 legs, not a sale, offset or
  // refinance vehicle, not a stub. A refinance target of 0 means "not a
  // refinance request" (0068); null means the tag was not read, which on a
  // lender offer is still not one (a refinance request is a borrower offer). The posting time is the offer's on-chain
  // creation time (first seen where the creation stamp is missing). A basket
  // offer belongs to no pair (`pairScope.ts`) and takes no place in the read.
  const bookRes = await db
    .prepare(
      `SELECT offer_id, creator, lending_asset, collateral_asset, created_at, first_seen_at,
              first_seen_block, cancelled_at, expires_at
         FROM offers
        WHERE chain_id = ? AND offer_type = 0 AND created_at > ?
          AND asset_type = 0 AND collateral_asset_type = 0 AND ${pairCollateralSql('collateral_asset')}
          AND is_sale_vehicle = 0 AND is_offset_vehicle = 0
          AND (refinance_target_loan_id = 0 OR refinance_target_loan_id IS NULL) AND is_stub = 0
        LIMIT ?`,
    )
    .bind(chainId, since, OFFER_SCAN_CAP + 1)
    .all<BookOfferRow>();
  const signedRes = await db
    .prepare(
      // signed-offer-read: the hold is applied in code: lenderWait counts a held
      // order only from its public_from (heldUntil), never before.
      `SELECT order_hash, signer, lending_asset, collateral_asset, created_at, status,
              ended_at, expires_at, deadline, public_from
         FROM signed_offers
        WHERE chain_id = ?1 AND offer_type = 0 AND (created_at > ?2 OR public_from > ?2)
          AND ${signedOfferCurrentSql('signed_offers')}
          AND asset_type = 0 AND collateral_asset_type = 0
        LIMIT ?3`,
    )
    .bind(chainId, since, OFFER_SCAN_CAP + 1)
    .all<SignedOfferRow>();
  // A fill follows its posting, so every fill of an offer posted after
  // `since` opened a loan after it.
  const loanRes = await db
    .prepare(
      `SELECT loan_id, offer_id, start_at, start_block, borrower, init_borrower
         FROM loans WHERE chain_id = ? AND start_at > ?
        LIMIT ?`,
    )
    .bind(chainId, since, LOAN_SCAN_CAP + 1)
    .all<LoanRow>();
  const fillRes = await db
    .prepare(
      `SELECT kind, args_json, block_at FROM activity_events
        WHERE chain_id = ? AND kind IN (${FILL_KINDS.map(() => '?').join(', ')}) AND block_at > ?
        LIMIT ?`,
    )
    .bind(chainId, ...FILL_KINDS, since, FILL_EVENT_SCAN_CAP + 1)
    .all<FillEventRow>();

  const book = bookRes.results ?? [];
  const signed = signedRes.results ?? [];
  const loans = loanRes.results ?? [];
  const fills = fillRes.results ?? [];
  if (
    book.length > OFFER_SCAN_CAP ||
    signed.length > OFFER_SCAN_CAP ||
    loans.length > LOAN_SCAN_CAP ||
    fills.length > FILL_EVENT_SCAN_CAP
  ) {
    return null;
  }

  if (signed.some((o) => o.status !== 'active' && o.ended_at === null)) return null;

  const borrowerOf = (l: LoanRow) => lc(l.init_borrower) ?? lc(l.borrower);
  const loanById = new Map<number, LoanRow>();
  for (const l of loans) loanById.set(l.loan_id, l);

  // The fill events, parsed once: a signed offer's by order hash, an
  // on-chain match's by the lender offer it filled.
  const signedFills: Array<{ hash: string; loanId: number; at: number }> = [];
  const matchedLoans: Array<{ offerId: number; loanId: number }> = [];
  for (const f of fills) {
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(f.args_json) as Record<string, unknown>;
    } catch {
      continue;
    }
    const loanId = Number(args.loanId);
    if (!Number.isSafeInteger(loanId)) continue;
    if (f.kind === 'OfferMatched') {
      const offerId = Number(args.lenderOfferId);
      if (Number.isSafeInteger(offerId)) matchedLoans.push({ offerId, loanId });
      continue;
    }
    const hash = lc(typeof args.orderHash === 'string' ? args.orderHash : null);
    if (hash && f.block_at !== null) signedFills.push({ hash, loanId, at: f.block_at });
  }

  // Each book offer's first loan (earliest start, then lowest id): the loans
  // that record it (an accepted offer) and the loans a match opened from it.
  const firstLoanByOffer = new Map<number, LoanRow>();
  const consider = (offerId: number, l: LoanRow) => {
    const prev = firstLoanByOffer.get(offerId);
    if (!prev || l.start_at < prev.start_at || (l.start_at === prev.start_at && l.loan_id < prev.loan_id)) {
      firstLoanByOffer.set(offerId, l);
    }
  };
  for (const l of loans) consider(l.offer_id, l);
  for (const m of matchedLoans) {
    const l = loanById.get(m.loanId);
    if (l) consider(m.offerId, l);
  }

  const out: WaitOffer[] = [];
  for (const o of book) {
    const first = firstLoanByOffer.get(o.offer_id) ?? null;
    out.push({
      lendingAsset: o.lending_asset.toLowerCase(),
      collateralAsset: o.collateral_asset.toLowerCase(),
      creator: o.creator.toLowerCase(),
      postedAt: o.created_at > 0 ? o.created_at : o.first_seen_at,
      firstFillAt: first ? first.start_at : null,
      firstFillBorrower: first ? borrowerOf(first) : null,
      cancelledAt: o.cancelled_at ?? null,
      expiresAt: o.expires_at > 0 ? o.expires_at : null,
      // Made at the moment it filled: its first loan opened in the block it
      // was created in (a signed offer, a standing-instruction, instant or
      // collection slice). It never waited on the book.
      madeAtFill: first !== null && first.start_block === o.first_seen_block,
      heldUntil: null,
      usedUpHeldAt: null,
    });
  }

  // A signed offer's fills, from its fill events, by order hash.
  const fillsByHash = new Map<string, Array<{ at: number; loanId: number }>>();
  for (const f of signedFills) {
    const list = fillsByHash.get(f.hash) ?? [];
    list.push({ at: f.at, loanId: f.loanId });
    fillsByHash.set(f.hash, list);
  }
  for (const o of signed) {
    // The earliest fill AT OR AFTER it joined the market: its posting, or for
    // a reserved order the later of that and its opening to everyone. A ranged
    // order can fill in part before its remainder is posted to the book (the
    // book stamps the remainder's posting time), and a reserved one before it
    // opens; a fill before that is not a fill of what the market was offered,
    // so it is never read as a wait.
    const reserved = o.public_from !== 0;
    const joinedAt = Math.max(o.created_at, o.public_from ?? Number.POSITIVE_INFINITY);
    let fill: { at: number; loanId: number } | null = null;
    let lastFillAt: number | null = null;
    for (const f of fillsByHash.get(o.order_hash.toLowerCase()) ?? []) {
      if (f.at >= joinedAt && (!fill || f.at < fill.at)) fill = f;
      if (lastFillAt === null || f.at > lastFillAt) lastFillAt = f.at;
    }
    const loan = fill ? loanById.get(fill.loanId) ?? null : null;
    const ended = o.status === 'cancelled' || o.status === 'nonce_burned';
    out.push({
      lendingAsset: o.lending_asset.toLowerCase(),
      collateralAsset: o.collateral_asset.toLowerCase(),
      creator: o.signer.toLowerCase(),
      postedAt: o.created_at,
      firstFillAt: fill ? fill.at : null,
      firstFillBorrower: loan ? borrowerOf(loan) : null,
      cancelledAt: ended ? o.ended_at : null,
      expiresAt: signedOfferEndsAt(o.expires_at, o.deadline),
      madeAtFill: false,
      // #4810 — a reserved order joins the market when it opens to everyone.
      heldUntil: o.public_from === 0 ? null : o.public_from === null ? Number.POSITIVE_INFINITY : o.public_from,
      // Filled with no fill since it joined: its reserved takers used it up.
      usedUpHeldAt: reserved && o.status === 'filled' && fill === null ? (lastFillAt ?? o.ended_at) : null,
    });
  }
  return out.filter((o) => o.lendingAsset !== ZERO);
}

/** `asOf` is the moment the figure is stated for, so the moment its window
 *  reaches back from. */
function rowJson(chainId: number, day: number, f: WaitFigure, asOf: number) {
  return {
    c: chainId,
    l: f.lendingAsset,
    k: f.collateralAsset,
    w: f.windowDays,
    d: day,
    s: f.state,
    r: f.reason,
    n: f.posted,
    f: f.filled,
    x: f.cancelled,
    e: f.expired,
    o: f.open,
    o1: f.oneAddress,
    eh: f.endedHeld,
    ln: f.lenders,
    p25: f.p25Sec,
    p50: f.medianSec,
    p75: f.p75Sec,
    at: asOf,
  };
}

/** What the gate reads: the ingest's caught-up time, whether a reorg
 *  rebuild is pending, and from when the history is whole. */
export interface IngestGate {
  ingestedBefore: number | null;
  replayPending: boolean;
  historyFrom: number | null;
}

/** True when the network's index is not caught up, so no figure is current. */
export function ingestBehind(g: IngestGate, now: number): boolean {
  return g.ingestedBefore === null || now - g.ingestedBefore > INDEX_STALE_AFTER_SEC || g.replayPending;
}

/** The latest moment the index can state a figure for: its own time, never
 *  past the server's. */
function indexedNow(g: IngestGate, now: number): number {
  return Math.min(now, g.ingestedBefore ?? now);
}

/** The three gate reads, as statements to run in one batch. */
function gateStatements(db: D1Database, chainId: number): D1PreparedStatement[] {
  return [
    db.prepare('SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?').bind(chainId, INGESTED_BEFORE_TIME_KIND),
    db
      // signed-offer-read: whether any replay is pending; names no order.
      .prepare('SELECT 1 AS pending FROM signed_offers WHERE chain_id = ? AND replay_pending_through IS NOT NULL LIMIT 1')
      .bind(chainId),
    db.prepare('SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?').bind(chainId, HISTORY_FROM_KIND),
  ];
}

function gateOf(results: ReadonlyArray<D1Result<unknown>>): IngestGate {
  const num = (r: D1Result<unknown> | undefined) => {
    const v = (r?.results?.[0] as { last_block?: number } | undefined)?.last_block;
    return typeof v === 'number' ? v : null;
  };
  return {
    ingestedBefore: num(results[0]),
    replayPending: (results[1]?.results?.length ?? 0) > 0,
    historyFrom: num(results[2]),
  };
}

/**
 * Recompute today's rows for one chain. `retentionDays` is the cancelled-
 * offer retention the index ran with before #4145: the first pass records
 * that the history is whole from that far back only.
 */
export async function refreshLenderWaitForChain(
  db: D1Database,
  chainId: number,
  now: number,
  retentionDays: number,
): Promise<{ rows: number } | { capped: true } | { behind: true }> {
  const gate = gateOf(
    await db.batch([
      // From when the history is whole. The old prune removed only offers
      // cancelled longer ago than the retention, so it is whole from that
      // far back. On a Diamond whose epoch the indexer earned by a reset
      // (not adopted blind) after that point, the old prune never reached
      // into the epoch, so it is whole from the start: 0. (The one residue:
      // an offer posted and cancelled before the indexer adopted a Diamond
      // deployed over a retention period earlier.)
      db
        .prepare(
          `INSERT OR IGNORE INTO indexer_cursor (chain_id, kind, last_block, updated_at)
           SELECT ?1, ?2,
                  CASE WHEN EXISTS (SELECT 1 FROM indexer_deployment
                                     WHERE chain_id = ?1 AND adopted_blind = 0 AND adopted_at > ?3)
                       THEN 0 ELSE ?3 END,
                  ?4`,
        )
        .bind(chainId, HISTORY_FROM_KIND, now - retentionDays * DAY, now),
      ...gateStatements(db, chainId),
    ]).then((r) => r.slice(1)),
  );
  // A figure from a partial index would be a wrong one: write nothing.
  if (ingestBehind(gate, now)) return { behind: true };
  // The figure is stated as of the index's own time, the clock the book
  // releases a reserved order on (`signedOfferPublicSql`): by the server's
  // clock an order the book still keeps back would be counted (#4944 r6).
  const asOf = indexedNow(gate, now);
  const longest = Math.max(...WAIT_WINDOWS);
  const offers = await readWaitOffers(db, chainId, asOf - longest * DAY);
  if (offers === null) return { capped: true };
  const day = Math.floor(now / DAY);
  const rows = WAIT_WINDOWS.flatMap((w) => waitFigures(offers, w, asOf).map((f) => rowJson(chainId, day, f, asOf)));
  // A pair that had a row earlier today and has no counted offer now keeps
  // that row; drop it so today's rows are this run's alone.
  await db.batch([
    db.prepare('DELETE FROM lender_pair_wait_daily WHERE chain_id = ? AND day = ?').bind(chainId, day),
    db
      .prepare(
        `INSERT INTO lender_pair_wait_daily
           (chain_id, lending_asset, collateral_asset, window_days, day, state, reason,
            posted, filled, cancelled, expired, open_count, one_address, lenders,
            p25_sec, median_sec, p75_sec, computed_at, ended_held)
         SELECT json_extract(value, '$.c'), json_extract(value, '$.l'), json_extract(value, '$.k'),
                json_extract(value, '$.w'), json_extract(value, '$.d'), json_extract(value, '$.s'),
                json_extract(value, '$.r'), json_extract(value, '$.n'), json_extract(value, '$.f'),
                json_extract(value, '$.x'), json_extract(value, '$.e'), json_extract(value, '$.o'),
                json_extract(value, '$.o1'), json_extract(value, '$.ln'), json_extract(value, '$.p25'),
                json_extract(value, '$.p50'), json_extract(value, '$.p75'), json_extract(value, '$.at'),
                json_extract(value, '$.eh')
           FROM json_each(?)`,
      )
      .bind(JSON.stringify(rows)),
  ]);
  return { rows: rows.length };
}

/** The pass over every served chain; one chain's failure never stops the next. */
export async function refreshLenderWait(
  db: D1Database,
  chainIds: number[],
  now: number,
  retentionDays: number,
): Promise<void> {
  for (const chainId of chainIds) {
    try {
      const r = await refreshLenderWaitForChain(db, chainId, now, retentionDays);
      if ('behind' in r) {
        console.log(`[lenderWait] chain ${chainId}: index not caught up; nothing written this run`);
      } else if ('capped' in r) {
        console.warn(`[lenderWait] chain ${chainId}: a scan reached its cap, or an ended order's time is unknown; nothing written this run`);
      } else {
        console.log(`[lenderWait] chain ${chainId}: ${r.rows} rows`);
      }
    } catch (err) {
      console.error(`[lenderWait] chain ${chainId} failed`, redactedError(err));
    }
  }
}

// ─── Read ────────────────────────────────────────────────────────────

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

export function handleLenderWaitPreflight(): Response {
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

interface StoredRow {
  window_days: number;
  day: number;
  state: string;
  reason: string | null;
  posted: number;
  filled: number;
  cancelled: number;
  expired: number;
  open_count: number;
  one_address: number;
  /** NULL on a row written before #4810. */
  ended_held: number | null;
  lenders: number;
  p25_sec: number | null;
  median_sec: number | null;
  p75_sec: number | null;
  /** The index's time the figure is stated for. */
  computed_at: number;
}

const emptyWindow = (
  windowDays: number,
  state: 'not-computed' | 'indexer-behind' | 'history-incomplete',
): LenderWaitWindow => ({
  windowDays,
  state,
  reason: null,
  posted: 0,
  filled: 0,
  cancelled: 0,
  expired: 0,
  open: 0,
  oneAddress: 0,
  endedHeld: 0,
  lenders: 0,
  p25Sec: null,
  medianSec: null,
  p75Sec: null,
});

function windowOf(r: StoredRow): LenderWaitWindow {
  return {
    windowDays: r.window_days,
    // The pass writes only these two states (`rowJson`).
    state: r.state === 'shown' ? 'shown' : 'withheld',
    reason: r.state === 'shown' ? null : 'not-enough-activity',
    posted: r.posted,
    filled: r.filled,
    cancelled: r.cancelled,
    expired: r.expired,
    open: r.open_count,
    oneAddress: r.one_address,
    endedHeld: r.ended_held,
    lenders: r.lenders,
    p25Sec: r.p25_sec,
    medianSec: r.median_sec,
    p75Sec: r.p75_sec,
  };
}

/**
 * The answer from the stored rows of the latest written day and the gate.
 * Pure, so the tests run real rows through the shared parser.
 */
export function lenderWaitAnswerOf(
  scope: { chainId: number; lendingAsset: string; collateralAsset: string },
  rows: readonly StoredRow[],
  gate: IngestGate,
  now: number,
): LenderWaitAnswer {
  const asOf = rows.length ? Math.max(...rows.map((r) => r.computed_at)) : null;
  const behind = ingestBehind(gate, now) || (asOf !== null && now - asOf > PASS_STALE_AFTER_SEC);
  const byWindow = new Map(rows.map((r) => [r.window_days, r]));
  // A window reaches back from the time its figure is stated for (the index's
  // time when there is no row); it is whole only if the history is whole from its start.
  const from = asOf ?? indexedNow(gate, now);
  // No marker means the pass has not run on this network (it writes the
  // marker before any row); a row without one is not trusted as whole.
  const incomplete = (w: number) =>
    gate.historyFrom === null ? rows.length > 0 : from - w * DAY < gate.historyFrom;
  return {
    ...scope,
    notice: LENDER_WAIT_NOTICE,
    day: rows[0]?.day ?? null,
    asOf,
    historyFrom: gate.historyFrom,
    rule: LENDER_WAIT_RULE,
    windows: LENDER_WAIT_WINDOWS.map((w) => {
      if (behind) return emptyWindow(w, 'indexer-behind');
      if (incomplete(w)) return emptyWindow(w, 'history-incomplete');
      const r = byWindow.get(w);
      return r ? windowOf(r) : emptyWindow(w, 'not-computed');
    }),
  };
}

const ASSET_RE = /^0x[0-9a-fA-F]{40}$/;

/** GET /lenders/wait — one pair's latest figure. */
export async function handleLenderWait(req: Request, env: Env): Promise<Response> {
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.LENDER_WAIT_RATELIMIT));
  if (refusal) return json({ error: refusal.error }, refusal.status, 'no-store');
  const url = new URL(req.url);
  const lending = url.searchParams.get('lendingAsset');
  const collateral = url.searchParams.get('collateralAsset');
  if (!lending || !ASSET_RE.test(lending)) return json({ error: 'bad-lending-asset' }, 400);
  if (!collateral || !ASSET_RE.test(collateral)) return json({ error: 'bad-collateral-asset' }, 400);
  if (isBasketCollateral(collateral)) return json(BASKET_NOT_A_PAIR, 400);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  const scope = { chainId, lendingAsset: lending.toLowerCase(), collateralAsset: collateral.toLowerCase() };
  try {
    const [rowsRes, ...gateRes] = await env.DB.batch([
      env.DB.prepare(
        `SELECT window_days, day, state, reason, posted, filled, cancelled, expired, open_count,
                one_address, ended_held, lenders, p25_sec, median_sec, p75_sec, computed_at
           FROM lender_pair_wait_daily
          WHERE chain_id = ?1 AND lending_asset = ?2 AND collateral_asset = ?3
            AND day = (SELECT MAX(day) FROM lender_pair_wait_daily
                        WHERE chain_id = ?1 AND lending_asset = ?2 AND collateral_asset = ?3)`,
      ).bind(scope.chainId, scope.lendingAsset, scope.collateralAsset),
      ...gateStatements(env.DB, chainId),
    ]);
    const rows = (rowsRes.results ?? []) as StoredRow[];
    return json(lenderWaitAnswerOf(scope, rows, gateOf(gateRes), Math.floor(Date.now() / 1000)));
  } catch (err) {
    console.error('[lenderWait] read failed', redactedError(err));
    return json({ error: 'lender-wait-failed' }, 500, 'no-store');
  }
}
