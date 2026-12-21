/**
 * GET /health/keeper rolls up the same deployment-bound observations as
 * GET /keeper/steps. Only a complete set of positive observations from
 * one scan establishes coverage. A failed or disabled step does not prove
 * the whole pass is switched off. Unobserved passes remain unknown.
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
    .prepare(`SELECT s.pass, MAX(s.observed_at) AS reported_at, 60 AS interval_sec, NULL AS build,
       CASE WHEN MIN(s.armed) = 1 AND MIN(s.observed_at) = MAX(s.observed_at)
         AND (s.pass != 'standingInstructions' OR COUNT(*) = 2)
       THEN 'present' ELSE 'unknown' END AS armed
       FROM keeper_step_status s JOIN indexer_deployment d ON d.chain_id = s.chain_id
       WHERE s.chain_id = ? AND d.reset_pending = 0 AND lower(d.diamond) = s.diamond
         AND ((s.pass = 'matcher' AND s.step = 'roll')
           OR (s.pass = 'standingInstructions' AND s.step IN ('topUp', 'payments'))
           OR (s.pass = 'autoLifecycle' AND s.step = 'extend'))
       GROUP BY s.pass ORDER BY s.pass`)
    .bind(chainId)
    .all<PostureRow>();
  const rows: KeeperPassRow[] = [];
  let newest: number | null = null;
  for (const r of res.results ?? []) {
    if (typeof r.pass !== 'string' || r.pass === '') continue;
    const reportedAt = typeof r.reported_at === 'number' && Number.isSafeInteger(r.reported_at) ? r.reported_at : null;
    if (reportedAt === null) continue;
    const stale = reportedAt > now || now - reportedAt > staleAfterSeconds(r.interval_sec);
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

/** The named reasons a steps row may carry (#4855). Anything else the table
 *  holds is reported as null, so the endpoint can only ever publish a code. */
const STEP_REASONS = new Set(['GAS_TOKEN_UNCONFIGURED', 'FEE_MODEL_UNSUPPORTED', 'GAS_PRICE_UNAVAILABLE']);
function publicStepReason(v: unknown): string | null {
  return typeof v === 'string' && STEP_REASONS.has(v) ? v : null;
}

/** A recent step scan is stronger evidence than the pass switch.
 * Filter on the current deployment even while a reset is pending. */
export async function handleKeeperSteps(req: Request, db: D1Like, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const chainId = parseTokenChainId(new URL(req.url).searchParams.get('chainId'));
  const headers = { ...HEADERS, 'Cache-Control': 'no-store' };
  if (chainId === null) return Response.json({ error: 'Invalid chainId' }, { status: 400, headers });
  try {
    const { results } = await db.prepare(
      `SELECT s.pass, s.step, s.diamond, s.observed_at, s.armed, s.reason
       FROM keeper_step_status s JOIN indexer_deployment d ON d.chain_id = s.chain_id
       WHERE s.chain_id = ? AND d.reset_pending = 0 AND lower(d.diamond) = s.diamond
         AND ((s.pass = 'matcher' AND s.step IN ('roll', 'recommit'))
           OR (s.pass = 'standingInstructions' AND s.step IN ('topUp', 'payments'))
           OR (s.pass = 'autoLifecycle' AND s.step = 'extend')
           OR (s.pass = 'protectedAccount' AND s.step = 'owner alerts'))
       ORDER BY s.pass, s.step`
    ).bind(chainId).all<{ pass: string; step: string; diamond: string; observed_at: number; armed: number; reason: unknown }>();
    const steps = (results ?? []).map(({ pass, step, diamond, observed_at: observedAt, armed, reason }) => ({
      pass, step, diamond, observedAt, armed: armed === 1,
      running: armed === 1 && Number.isSafeInteger(observedAt) && observedAt <= now && now - observedAt <= KEEPER_POSTURE_MIN_STALE_SEC,
      // #4855 — why the step is not running, as a fixed public code, or null.
      reason: publicStepReason(reason),
    }));
    return Response.json({ chainId, staleAfterSeconds: KEEPER_POSTURE_MIN_STALE_SEC, steps }, { headers });
  } catch {
    return Response.json({ error: 'unavailable' }, { status: 503, headers });
  }
}
