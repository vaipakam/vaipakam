/**
 * The keeper's own report of which passes are on, per network (#4582
 * follow-up), read from the indexer's `GET /health/keeper?chainId=N`.
 *
 * The keeper writes one posture row per pass per network; the indexer serves
 * them and already turns a row the keeper has not refreshed in time into
 * `unknown`, so a stopped keeper is never repeated as "on". This module only
 * reads and checks that answer:
 *
 *  - A pass with no row is NOT listed, and every caller reads a missing pass
 *    as `unknown` (`runnerPosture`, the Auto-lend matcher line, ...): only
 *    the keeper's own row says a pass is off.
 *  - An answer that cannot be read (no indexer configured, a network
 *    failure, a 503 before the posture table exists, an answer for another
 *    network, a body of the wrong shape) is `null`, which the capability
 *    service states as "keeper status unknown" with no rows.
 *  - A value the app does not recognise reads `unknown`, never `present`.
 *
 * Posture only: the route carries no keys, wallets or figures, and nothing
 * here sends anything.
 */
import type { KeeperPassPosture, Posture } from './types';

/** How often the posture is read again while the app is open. Short beside
 *  the loupe snapshot's ten minutes: a pass switched off should show within
 *  a few minutes, and the route itself is cached for a minute. */
export const KEEPER_POLL_MS = 2 * 60_000;

/** How long one read may take before it is abandoned for the next origin. */
export const KEEPER_READ_TIMEOUT_MS = 10_000;

/** One network's keeper posture as the app holds it. */
export interface KeeperReport {
  chainId: number;
  /** When the keeper last wrote any row (unix seconds), or null if never. */
  reportedAt: number | null;
  rows: KeeperPassPosture[];
}

function armedOf(v: unknown): Posture {
  return v === 'present' || v === 'absent' ? v : 'unknown';
}

function unixSeconds(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
}

/**
 * Check one answer of the route. Returns `null` when the body is not an
 * answer for `chainId` in the route's shape; a row that is malformed is
 * dropped (its pass then reads `unknown`), never repaired into a posture.
 * A pass listed twice keeps its first row only if both agree; otherwise it
 * reads `unknown`, since the app cannot tell which report is current.
 */
export function parseKeeperReport(body: unknown, chainId: number): KeeperReport | null {
  if (typeof body !== 'object' || body === null) return null;
  const b = body as { chainId?: unknown; reportedAt?: unknown; rows?: unknown };
  if (b.chainId !== chainId || !Array.isArray(b.rows)) return null;
  const byPass = new Map<string, KeeperPassPosture>();
  for (const raw of b.rows) {
    if (typeof raw !== 'object' || raw === null) continue;
    const r = raw as { pass?: unknown; armed?: unknown; reportedAt?: unknown };
    if (typeof r.pass !== 'string' || r.pass === '') continue;
    const reportedAt = unixSeconds(r.reportedAt);
    if (reportedAt === null) continue;
    const row: KeeperPassPosture = { pass: r.pass, armed: armedOf(r.armed), reportedAt };
    const seen = byPass.get(r.pass);
    if (seen === undefined) byPass.set(r.pass, row);
    else if (seen.armed !== row.armed) byPass.set(r.pass, { pass: r.pass, armed: 'unknown', reportedAt: null });
  }
  const rows = [...byPass.values()];
  // The top-level time is the newest row's; recompute it from the rows kept
  // rather than trusting a figure no row supports.
  let newest: number | null = null;
  for (const r of rows) if (r.reportedAt !== null && (newest === null || r.reportedAt > newest)) newest = r.reportedAt;
  return { chainId, reportedAt: newest, rows };
}

type FetchLike = (input: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * Read the posture for `chainId` from the first indexer origin that answers
 * with a well-formed report, trying each in order. `null` when none does (or
 * no origin is configured): the posture is then unknown, and stated so.
 */
export async function readKeeperReport(
  origins: readonly string[],
  chainId: number,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): Promise<KeeperReport | null> {
  for (const origin of origins) {
    const url = new URL('/health/keeper', origin);
    url.searchParams.set('chainId', String(chainId));
    try {
      const res = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(KEEPER_READ_TIMEOUT_MS) });
      if (!res.ok) continue;
      const report = parseKeeperReport(await res.json(), chainId);
      if (report !== null) return report;
    } catch {
      // The next origin, if any; an unread posture is stated as unknown.
    }
  }
  return null;
}
