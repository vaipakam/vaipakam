/**
 * #3822 — "Already due on this date": for one pair and one UTC date, how
 * many open loans fall due that day and their total outstanding amount.
 *
 * The app shows it beside the optional "Due on a shared date" choice, so a
 * user sees the crowding before picking a date. The due date counted is the
 * one the indexer already states for a loan (`/loans/*` `deadlines.maturity`):
 * the loan clock's, the original due date moved by the protocol's paused time
 * since the loan's start (`@vaipakam/lib/loanClock`), never start plus term
 * worked out again. A loan falls due at its own opening time of day, so "due
 * on a date" means its due moment falls inside that UTC day.
 *
 * What it reads is the `loans` table, rebuilt from chain events. A chain
 * whose pause log or grace schedule this indexer does not know is answered
 * `available: false` with the reason, because a due date that might be early
 * is not stated as current. While a pause is in force every open loan's due
 * date moves with the clock; the answer is then dated `asOf` and says
 * `pauseInForce`, as the loan reads do. It is not part of the public feed.
 */
import { loanMaturity, pausedSecondsAt, pauseInForceAt, type PauseLog } from '@vaipakam/lib/loanClock';
import { readLoanClockSnapshot } from '@vaipakam/lib/loanClockSnapshot';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { type Env } from './env';
import { BASKET_NOT_A_PAIR, isBasketCollateral } from './pairScope';
import { chainNotServed, requestedChainId } from './servedChain';

const DAY = 86_400;

/**
 * The most loans one answer reads. A day for one pair holding more is
 * answered `available: false` (`over-read-limit`) rather than with a count
 * that would be a floor dressed as a total.
 */
export const DUE_ON_DATE_READ_LIMIT = 5_000;

/** One candidate loan, as the read selects it. */
export interface DueCandidate {
  start_time: number;
  duration_days: number;
  principal: string;
}

/** A `YYYY-MM-DD` UTC date as the unix second its day starts; null if malformed. */
export function utcDayStart(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(ms);
  // Reject a date the calendar rolls over (2026-02-30 → March 2).
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) {
    return null;
  }
  return ms / 1000;
}

/**
 * The pure count: of the candidates, those whose stated due date (as of
 * `nowSec`, on `pauseLog`) falls in `[dayStart, dayStart + 1 day)`, and the
 * sum of their outstanding principal.
 */
export function countDueOnDay(
  candidates: readonly DueCandidate[],
  dayStart: number,
  pauseLog: PauseLog,
  nowSec: bigint,
): { count: number; totalPrincipal: string } {
  const from = BigInt(dayStart);
  const to = from + BigInt(DAY);
  let count = 0;
  let total = 0n;
  for (const c of candidates) {
    if (c.start_time <= 0) continue;
    const maturity = loanMaturity(
      { startTime: BigInt(c.start_time), durationDays: BigInt(c.duration_days) },
      pauseLog,
      nowSec,
    );
    if (maturity < from || maturity >= to) continue;
    count++;
    if (/^[0-9]+$/.test(c.principal)) total += BigInt(c.principal);
  }
  return { count, totalPrincipal: total.toString() };
}

/** A minute's cache for an answer; none for a refusal or a failure. */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': status === 200 ? 'public, max-age=60' : 'no-store',
    },
  });
}

/**
 * GET /loans/due-on?chainId=&lendingAsset=&collateralAsset=&date=YYYY-MM-DD
 */
export async function handleLoansDueOn(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  const lendingAsset = (url.searchParams.get('lendingAsset') ?? '').toLowerCase();
  const collateralAsset = (url.searchParams.get('collateralAsset') ?? '').toLowerCase();
  const date = url.searchParams.get('date') ?? '';
  if (!/^0x[0-9a-f]{40}$/.test(lendingAsset) || !/^0x[0-9a-f]{40}$/.test(collateralAsset)) {
    return json({ error: 'bad-pair' }, 400);
  }
  if (isBasketCollateral(collateralAsset)) return json(BASKET_NOT_A_PAIR, 400);
  const dayStart = utcDayStart(date);
  if (dayStart === null) return json({ error: 'bad-date' }, 400);

  const base = { chainId, lendingAsset, collateralAsset, date };
  try {
    const clock = await readLoanClockSnapshot(env.DB, chainId);
    if (!clock.known) return json({ ...base, available: false, reason: clock.reason });
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    const { pauseLog } = clock.snapshot;
    // A loan's credit is at most the protocol's whole paused time, so its
    // ORIGINAL due date is at most that far before its stated one: the
    // window below holds every loan that can fall due on the day, and the
    // exact rule then decides each. The expression matches migration 0040's
    // `idx_loans_calendar_maturity`.
    const maxCredit = Number(pausedSecondsAt(pauseLog, nowSec));
    const rows = await env.DB.prepare(
      `SELECT start_time, duration_days, principal FROM loans
        WHERE chain_id = ? AND status = 'active' AND is_stub = 0 AND is_sale_vehicle = 0
          AND start_time > 0
          AND (start_time + duration_days * 86400) >= ? AND (start_time + duration_days * 86400) < ?
          AND lending_asset = ? AND collateral_asset = ?
        LIMIT ?`,
    )
      .bind(chainId, dayStart - maxCredit, dayStart + DAY, lendingAsset, collateralAsset, DUE_ON_DATE_READ_LIMIT + 1)
      .all<DueCandidate>();
    const candidates = rows.results ?? [];
    if (candidates.length > DUE_ON_DATE_READ_LIMIT) {
      return json({ ...base, available: false, reason: 'over-read-limit' });
    }
    const { count, totalPrincipal } = countDueOnDay(candidates, dayStart, pauseLog, nowSec);
    return json({
      ...base,
      available: true,
      count,
      totalPrincipal,
      pauseInForce: pauseInForceAt(pauseLog, nowSec),
      asOf: Number(nowSec),
    });
  } catch (err) {
    console.error('[dueOnDate] read failed', redactedError(err));
    return json({ error: 'due-on-failed' }, 500);
  }
}
