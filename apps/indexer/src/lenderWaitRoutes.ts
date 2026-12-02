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
 * The pass writes TODAY's row on every run (the figure as of that run) and
 * leaves earlier days as their last run wrote them, so a day's row is the
 * figure as it stood at the end of that day. It reads every lender offer
 * posted in the longest window in a bounded number of statements whatever
 * the pair count, and writes in one statement (`json_each`).
 *
 * The read is one indexed query. A network whose index or pass is behind is
 * answered `indexer-behind` with no figure, never with a stale one as if it
 * were current.
 */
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
import { chainNotServed, requestedChainId } from './servedChain';
import { CURSOR_KIND } from './chainIndexer';
import { DAY, MIN_POSTED, WAIT_WINDOWS, waitFigures, type WaitFigure, type WaitOffer } from './lenderWait';

/** Row caps on the pass's scans. Past a cap the pass writes nothing for the
 *  chain that run (a figure from part of the window would be a wrong one)
 *  and says so in its log. */
export const OFFER_SCAN_CAP = 20_000;
export const LOAN_SCAN_CAP = 40_000;
export const FILL_EVENT_SCAN_CAP = 20_000;

/** The pass's D1 statements per chain: book offers, signed offers, loans,
 *  signed fills, the one write. */
export const LENDER_WAIT_D1_PER_CHAIN = 5;

/** The index is behind when its cursor has not moved for this long. */
export const INDEX_STALE_AFTER_SEC = 30 * 60;
/** The pass is behind when its newest row is older than this. */
export const PASS_STALE_AFTER_SEC = 3 * 3600;

/** The signed-book fill events and the field naming the loan each opened. */
const SIGNED_FILL_KINDS = ['SignedOfferFilled', 'SignedOfferMatched'] as const;

/** The rule as every answer states it. */
export const LENDER_WAIT_RULE: LenderWaitRule = {
  minPosted: MIN_POSTED,
  counts: 'offers-posted-in-window',
  quantile: 'nearest-rank',
  excludes: [
    'offers-made-at-fill',
    'first-fill-by-posting-wallet',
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
  updated_at: number;
  expires_at: number;
  deadline: number;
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
  args_json: string;
  block_at: number | null;
}

/** The earlier of two expiry stamps, a zero meaning none. */
function earliestExpiry(a: number, b: number): number | null {
  const set = [a, b].filter((x) => x > 0);
  return set.length ? Math.min(...set) : null;
}

/**
 * The posted lender offers of one chain whose posting time is after `since`,
 * as the rule reads them. Returns null when a scan hit its cap.
 */
export async function readWaitOffers(db: D1Database, chainId: number, since: number): Promise<WaitOffer[] | null> {
  // Lender offers (offer_type 0) with ERC-20 legs, not a sale, offset or
  // refinance vehicle, not a stub. The posting time is the offer's on-chain
  // creation time (first seen where the creation stamp is missing).
  const bookRes = await db
    .prepare(
      `SELECT offer_id, creator, lending_asset, collateral_asset, created_at, first_seen_at,
              first_seen_block, cancelled_at, expires_at
         FROM offers
        WHERE chain_id = ? AND offer_type = 0 AND created_at > ?
          AND asset_type = 0 AND collateral_asset_type = 0
          AND is_sale_vehicle = 0 AND is_offset_vehicle = 0
          AND refinance_target_loan_id IS NULL AND is_stub = 0
        LIMIT ?`,
    )
    .bind(chainId, since, OFFER_SCAN_CAP + 1)
    .all<BookOfferRow>();
  const signedRes = await db
    .prepare(
      `SELECT order_hash, signer, lending_asset, collateral_asset, created_at, status,
              updated_at, expires_at, deadline
         FROM signed_offers
        WHERE chain_id = ? AND offer_type = 0 AND created_at > ?
          AND asset_type = 0 AND collateral_asset_type = 0
        LIMIT ?`,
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
      `SELECT args_json, block_at FROM activity_events
        WHERE chain_id = ? AND kind IN (${SIGNED_FILL_KINDS.map(() => '?').join(', ')}) AND block_at > ?
        LIMIT ?`,
    )
    .bind(chainId, ...SIGNED_FILL_KINDS, since, FILL_EVENT_SCAN_CAP + 1)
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

  const borrowerOf = (l: LoanRow) => lc(l.init_borrower) ?? lc(l.borrower);
  // Each offer's first loan (earliest start, then lowest id).
  const firstLoanByOffer = new Map<number, LoanRow>();
  const loanById = new Map<number, LoanRow>();
  for (const l of loans) {
    loanById.set(l.loan_id, l);
    const prev = firstLoanByOffer.get(l.offer_id);
    if (!prev || l.start_at < prev.start_at || (l.start_at === prev.start_at && l.loan_id < prev.loan_id)) {
      firstLoanByOffer.set(l.offer_id, l);
    }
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
    });
  }

  // A signed offer's fills, from its fill events: the earliest.
  const firstSignedFill = new Map<string, { at: number; loanId: number }>();
  for (const f of fills) {
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(f.args_json) as Record<string, unknown>;
    } catch {
      continue;
    }
    const hash = lc(typeof args.orderHash === 'string' ? args.orderHash : null);
    const loanId = Number(args.loanId);
    if (!hash || !Number.isSafeInteger(loanId) || f.block_at === null) continue;
    const prev = firstSignedFill.get(hash);
    if (!prev || f.block_at < prev.at) firstSignedFill.set(hash, { at: f.block_at, loanId });
  }
  for (const o of signed) {
    const fill = firstSignedFill.get(o.order_hash.toLowerCase()) ?? null;
    const loan = fill ? loanById.get(fill.loanId) ?? null : null;
    const ended = o.status === 'cancelled' || o.status === 'nonce_burned';
    out.push({
      lendingAsset: o.lending_asset.toLowerCase(),
      collateralAsset: o.collateral_asset.toLowerCase(),
      creator: o.signer.toLowerCase(),
      postedAt: o.created_at,
      firstFillAt: fill ? fill.at : null,
      firstFillBorrower: loan ? borrowerOf(loan) : null,
      // The signed book records when it saw the cancellation, not the block's
      // time; the gap is the index's own lag, minutes at most.
      cancelledAt: ended ? o.updated_at : null,
      expiresAt: earliestExpiry(o.expires_at, o.deadline),
      madeAtFill: false,
    });
  }
  return out.filter((o) => o.lendingAsset !== ZERO);
}

function rowJson(chainId: number, day: number, f: WaitFigure, now: number) {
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
    ln: f.lenders,
    p25: f.p25Sec,
    p50: f.medianSec,
    p75: f.p75Sec,
    at: now,
  };
}

/** Recompute today's rows for one chain. */
export async function refreshLenderWaitForChain(
  db: D1Database,
  chainId: number,
  now: number,
): Promise<{ rows: number } | { capped: true }> {
  const longest = Math.max(...WAIT_WINDOWS);
  const offers = await readWaitOffers(db, chainId, now - longest * DAY);
  if (offers === null) return { capped: true };
  const day = Math.floor(now / DAY);
  const rows = WAIT_WINDOWS.flatMap((w) => waitFigures(offers, w, now).map((f) => rowJson(chainId, day, f, now)));
  // A pair that had a row earlier today and has no counted offer now keeps
  // that row; drop it so today's rows are this run's alone.
  await db.batch([
    db.prepare('DELETE FROM lender_pair_wait_daily WHERE chain_id = ? AND day = ?').bind(chainId, day),
    db
      .prepare(
        `INSERT INTO lender_pair_wait_daily
           (chain_id, lending_asset, collateral_asset, window_days, day, state, reason,
            posted, filled, cancelled, expired, open_count, one_address, lenders,
            p25_sec, median_sec, p75_sec, computed_at)
         SELECT json_extract(value, '$.c'), json_extract(value, '$.l'), json_extract(value, '$.k'),
                json_extract(value, '$.w'), json_extract(value, '$.d'), json_extract(value, '$.s'),
                json_extract(value, '$.r'), json_extract(value, '$.n'), json_extract(value, '$.f'),
                json_extract(value, '$.x'), json_extract(value, '$.e'), json_extract(value, '$.o'),
                json_extract(value, '$.o1'), json_extract(value, '$.ln'), json_extract(value, '$.p25'),
                json_extract(value, '$.p50'), json_extract(value, '$.p75'), json_extract(value, '$.at')
           FROM json_each(?)`,
      )
      .bind(JSON.stringify(rows)),
  ]);
  return { rows: rows.length };
}

/** The pass over every served chain; one chain's failure never stops the next. */
export async function refreshLenderWait(db: D1Database, chainIds: number[], now: number): Promise<void> {
  for (const chainId of chainIds) {
    try {
      const r = await refreshLenderWaitForChain(db, chainId, now);
      if ('capped' in r) {
        console.warn(`[lenderWait] chain ${chainId}: a scan reached its cap; nothing written this run`);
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
  lenders: number;
  p25_sec: number | null;
  median_sec: number | null;
  p75_sec: number | null;
  computed_at: number;
}

const emptyWindow = (windowDays: number, state: 'not-computed' | 'indexer-behind'): LenderWaitWindow => ({
  windowDays,
  state,
  reason: null,
  posted: 0,
  filled: 0,
  cancelled: 0,
  expired: 0,
  open: 0,
  oneAddress: 0,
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
    lenders: r.lenders,
    p25Sec: r.p25_sec,
    medianSec: r.median_sec,
    p75Sec: r.p75_sec,
  };
}

/**
 * The answer from the stored rows of the latest written day and the index's
 * cursor. Pure, so the tests run real rows through the shared parser.
 */
export function lenderWaitAnswerOf(
  scope: { chainId: number; lendingAsset: string; collateralAsset: string },
  rows: readonly StoredRow[],
  cursorUpdatedAt: number | null,
  now: number,
): LenderWaitAnswer {
  const asOf = rows.length ? Math.max(...rows.map((r) => r.computed_at)) : null;
  const behind =
    cursorUpdatedAt === null ||
    now - cursorUpdatedAt > INDEX_STALE_AFTER_SEC ||
    (asOf !== null && now - asOf > PASS_STALE_AFTER_SEC);
  const byWindow = new Map(rows.map((r) => [r.window_days, r]));
  return {
    ...scope,
    notice: LENDER_WAIT_NOTICE,
    day: rows[0]?.day ?? null,
    asOf,
    rule: LENDER_WAIT_RULE,
    windows: LENDER_WAIT_WINDOWS.map((w) => {
      if (behind) return emptyWindow(w, 'indexer-behind');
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
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  const scope = { chainId, lendingAsset: lending.toLowerCase(), collateralAsset: collateral.toLowerCase() };
  try {
    const [rowsRes, cursorRes] = await env.DB.batch([
      env.DB.prepare(
        `SELECT window_days, day, state, reason, posted, filled, cancelled, expired, open_count,
                one_address, lenders, p25_sec, median_sec, p75_sec, computed_at
           FROM lender_pair_wait_daily
          WHERE chain_id = ?1 AND lending_asset = ?2 AND collateral_asset = ?3
            AND day = (SELECT MAX(day) FROM lender_pair_wait_daily
                        WHERE chain_id = ?1 AND lending_asset = ?2 AND collateral_asset = ?3)`,
      ).bind(scope.chainId, scope.lendingAsset, scope.collateralAsset),
      env.DB.prepare('SELECT updated_at FROM indexer_cursor WHERE chain_id = ? AND kind = ?').bind(chainId, CURSOR_KIND),
    ]);
    const rows = (rowsRes.results ?? []) as StoredRow[];
    const cursor = (cursorRes.results?.[0] as { updated_at?: number } | undefined)?.updated_at ?? null;
    return json(lenderWaitAnswerOf(scope, rows, cursor, Math.floor(Date.now() / 1000)));
  } catch (err) {
    console.error('[lenderWait] read failed', redactedError(err));
    return json({ error: 'lender-wait-failed' }, 500, 'no-store');
  }
}
