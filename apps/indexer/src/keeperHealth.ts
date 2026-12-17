/**
 * `GET /health/keeper?chainId=N`: whether each keeper pass is on, as the
 * keeper machine last reported it (#4584, for alpha05 #4583).
 *
 * WHY THIS EXISTS. The connected apps say whether an automatic runner (the
 * standing-instruction runner, the exit runner, the periodic settle, ...) is
 * on for a network. The keeper's own run record lives in its PRIVATE
 * database, which nothing outside the keeper may read, so the keeper writes
 * a posture row per pass per chain into the shared table
 * `keeper_pass_posture` (shared migration 0154) and this route serves it.
 *
 * WHAT IT REPORTS. One row per pass the keeper reported on this chain:
 *  - `pass`: the pass's name in the permissionless-steps ledger.
 *  - `armed`: `present` (the pass is on), `absent` (the keeper reported it
 *    off), or `unknown`. A row the keeper has not refreshed within
 *    max(15 minutes, 3 x the pass's own interval) reads `unknown`: the
 *    keeper may have stopped, so a stale "on" is never repeated as "on".
 *    A stored value this route does not recognise also reads `unknown`.
 *  - `reportedAt`: when the keeper wrote the row (unix seconds).
 *  - `build`: the keeper build that wrote it, or null.
 * `reportedAt` at the top is the newest row's, or null when none.
 *
 * A pass with NO row is not listed, and the caller reads it as `unknown`,
 * never `absent`: only the keeper's own report says a pass is off.
 *
 * Posture only: no keys, wallets, addresses, figures or flag values. D1
 * only, dispatched before `resolveEnv` like the other health reads. A read
 * failure (including the table not existing yet, before migration 0154)
 * answers 503, never cached: the posture cannot be stated then.
 */
import { redactedError } from '@vaipakam/lib/errorDescription';
import { parseTokenChainId } from './assetRankings';

/** The narrow D1 surface this route reads. */
interface D1Like {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all<T = unknown>(): Promise<{ results?: T[] }>;
    };
  };
}

export type KeeperArmed = 'present' | 'absent' | 'unknown';

export interface KeeperPassRow {
  pass: string;
  armed: KeeperArmed;
  reportedAt: number;
  build: string | null;
}

export interface KeeperHealth {
  chainId: number;
  reportedAt: number | null;
  rows: KeeperPassRow[];
}

/** The floor of the staleness bound, whatever a pass's own interval. */
export const KEEPER_POSTURE_MIN_STALE_SEC = 15 * 60;
/** How many of a pass's own intervals may pass before its row is stale. */
export const KEEPER_POSTURE_INTERVALS = 3;

interface PostureRow {
  pass: string;
  armed: unknown;
  interval_sec: unknown;
  reported_at: unknown;
  build: unknown;
}

/** The age past which a row reads `unknown`, from the pass's own interval. */
export function staleAfterSeconds(intervalSec: unknown): number {
  const n = typeof intervalSec === 'number' && Number.isFinite(intervalSec) && intervalSec > 0 ? intervalSec : 0;
  return Math.max(KEEPER_POSTURE_MIN_STALE_SEC, KEEPER_POSTURE_INTERVALS * n);
}

/** The stored posture as the route states it; anything unrecognised is unknown. */
function storedArmed(v: unknown): KeeperArmed {
  if (v === 'present' || v === 1) return 'present';
  if (v === 'absent' || v === 0) return 'absent';
  return 'unknown';
}

/** Read one chain's keeper posture. Throws when the table cannot be read. */
export async function readKeeperHealth(db: D1Like, chainId: number, now: number): Promise<KeeperHealth> {
  const res = await db
    .prepare('SELECT pass, armed, interval_sec, reported_at, build FROM keeper_pass_posture WHERE chain_id = ? ORDER BY pass')
    .bind(chainId)
    .all<PostureRow>();
  const rows: KeeperPassRow[] = [];
  let newest: number | null = null;
  for (const r of res.results ?? []) {
    if (typeof r.pass !== 'string' || r.pass === '') continue;
    const reportedAt = typeof r.reported_at === 'number' && Number.isSafeInteger(r.reported_at) ? r.reported_at : null;
    if (reportedAt === null) continue;
    // A row stamped ahead of this Worker's clock is fresh by age; a negative
    // age is not treated as staleness.
    const stale = now - reportedAt > staleAfterSeconds(r.interval_sec);
    rows.push({
      pass: r.pass,
      armed: stale ? 'unknown' : storedArmed(r.armed),
      reportedAt,
      build: typeof r.build === 'string' && r.build !== '' ? r.build : null,
    });
    if (newest === null || reportedAt > newest) newest = reportedAt;
  }
  return { chainId, reportedAt: newest, rows };
}

const HEADERS: HeadersInit = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  // Short: a pass turned off should show within a minute or so, and the
  // staleness rule is applied at read time, so a cached answer ages too.
  'Cache-Control': 'public, max-age=60',
};

/** The route. `db` is the shared D1 binding. */
export async function handleKeeperHealth(
  req: Request,
  db: D1Like,
  now: () => number = () => Math.floor(Date.now() / 1000),
): Promise<Response> {
  const chainId = parseTokenChainId(new URL(req.url).searchParams.get('chainId'));
  if (chainId === null) {
    return new Response(JSON.stringify({ error: 'chainId is required: the network chain id, a positive integer' }), {
      status: 400,
      headers: HEADERS,
    });
  }
  try {
    return new Response(JSON.stringify(await readKeeperHealth(db, chainId, now())), { headers: HEADERS });
  } catch (err) {
    console.error('[indexer] /health/keeper read failed', redactedError(err));
    return new Response(JSON.stringify({ error: 'unavailable' }), {
      status: 503,
      headers: { ...HEADERS, 'Cache-Control': 'no-store' },
    });
  }
}

/** A recent matcher scan is stronger evidence than the pass switch.
 * Filter on the current deployment even while a reset is pending. */
export async function handleKeeperSteps(req: Request, db: D1Like, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const chainId = parseTokenChainId(new URL(req.url).searchParams.get('chainId'));
  const headers = { ...HEADERS, 'Cache-Control': 'no-store' };
  if (chainId === null) return Response.json({ error: 'Invalid chainId' }, { status: 400, headers });
  try {
    const { results } = await db.prepare(
      `SELECT s.pass, s.step, s.diamond, s.observed_at, s.armed
       FROM keeper_step_status s JOIN indexer_deployment d ON d.chain_id = s.chain_id
       WHERE s.chain_id = ? AND d.reset_pending = 0 AND lower(d.diamond) = s.diamond
         AND s.pass = 'matcher' AND s.step = 'roll'`
    ).bind(chainId).all<{ pass: string; step: string; diamond: string; observed_at: number; armed: number }>();
    const steps = (results ?? []).map(({ pass, step, diamond, observed_at: observedAt, armed }) => ({
      pass, step, diamond, observedAt, armed: armed === 1,
      running: armed === 1 && Number.isSafeInteger(observedAt) && observedAt <= now && now - observedAt <= KEEPER_POSTURE_MIN_STALE_SEC,
    }));
    return Response.json({ chainId, staleAfterSeconds: KEEPER_POSTURE_MIN_STALE_SEC, steps }, { headers });
  } catch {
    return Response.json({ error: 'unavailable' }, { status: 503, headers });
  }
}
