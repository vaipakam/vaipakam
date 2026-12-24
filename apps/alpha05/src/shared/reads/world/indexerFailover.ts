/**
 * Index failover (#4427 A5): which of the build's indexer origins the world
 * rail reads.
 *
 * Each origin's own `GET /health/ingest` answer is judged by the one rule the
 * freshness stamp applies ({@link freshnessOf}): an origin is a candidate only
 * when its answer PROVES it describes this build's protocol contract on the
 * chain (never unknown or unavailable, nor rebuilding rows it cannot
 * attribute). Among the candidates one that answered its latest check beats
 * one whose latest check failed (a failed re-read keeps its last answer,
 * aged, which must not hold the rail on an origin that has gone quiet); then
 * one that is not rebuilding its records beats one that is (#3733: its lists
 * are partial); then the highest scanned block, then the list order. An
 * origin that cannot prove its deployment is refused by name, with its
 * reason, never read from.
 *
 * With no candidate the rail stays on the first origin, whose own freshness
 * then says why its figures cannot be shown as current: the app never moves
 * to an origin it could not attribute.
 */
import { freshnessOf, type Freshness, type IngestHealth } from './ingestHealth';
import type { IndexerClient, IndexerPoster } from './indexerClient';

/** One origin's latest health answer, or why there is none. */
export interface OriginHealth {
  origin: string;
  health: IngestHealth | null;
  /** The failure that produced a `null` health (or the last re-read's). */
  error: string | null;
  /** Seconds since this answer was received. */
  elapsedSec: number;
}

export interface OriginChoice {
  /** Index into the origins list of the one the rail reads. */
  index: number;
  /** That origin's freshness, by the stamp's rule. */
  freshness: Freshness;
  /** Every other origin (with its place in the list) and why it was not
   *  chosen. */
  others: readonly { index: number; origin: string; reason: OriginPassReason }[];
}

/** Why an origin was passed over: it could not prove this build's contract
 *  (with the stamp's own reason), or another proved one was further on. */
export type OriginPassReason =
  | { kind: 'unproven'; reason: string }
  | { kind: 'behind'; lastBlock: number }
  /** Proved and at the same block as the one read, which is earlier in the list. */
  | { kind: 'level'; lastBlock: number }
  /** Proved by an earlier answer, but its latest check failed while another
   *  proved origin answered. */
  | { kind: 'silent'; lastBlock: number }
  /** Rebuilding this chain's records (#3733), so its lists may be partial. */
  | { kind: 'rebuilding' };

export function chooseOrigin(answers: readonly OriginHealth[], chainId: number, diamond: string): OriginChoice | null {
  if (answers.length === 0) return null;
  const judged = answers.map((a) => ({ origin: a.origin, freshness: freshnessOf({ health: a.health, error: a.error, chainId, diamond, elapsedSec: a.elapsedSec }) }));
  type Proved = Exclude<Freshness, { kind: 'unavailable' | 'unknown' }>;
  const proved = (f: Freshness): f is Proved => (f.kind === 'rebuilding' ? f.proved : f.kind !== 'unavailable' && f.kind !== 'unknown');
  // -1: a rebuild that has no scan position yet ranks below every block.
  const blockOf = (f: Proved): number => (f.kind === 'rebuilding' ? (f.position?.lastBlock ?? -1) : f.lastBlock);
  // Rank: answered its latest check, then not rebuilding, then the highest
  // block; the list order breaks a tie (the first candidate seen keeps its
  // place).
  const better = (a: Proved, b: Proved): boolean => {
    const aLive = a.refreshError === null;
    const bLive = b.refreshError === null;
    if (aLive !== bLive) return aLive;
    const aWhole = a.kind !== 'rebuilding';
    if (aWhole !== (b.kind !== 'rebuilding')) return aWhole;
    return blockOf(a) > blockOf(b);
  };
  let best = -1;
  judged.forEach((j, i) => {
    const f = j.freshness;
    if (!proved(f)) return;
    if (best === -1 || better(f, judged[best]!.freshness as Proved)) best = i;
  });
  const index = best === -1 ? 0 : best;
  const chosenF = judged[index]!.freshness;
  const others = judged
    .map((j, i) => ({ j, i }))
    .filter(({ i }) => i !== index)
    .map(({ j, i }) => {
      const f = j.freshness;
      let reason: OriginPassReason;
      if (f.kind === 'rebuilding') reason = { kind: 'rebuilding' };
      else if (f.kind === 'unavailable' || f.kind === 'unknown') reason = { kind: 'unproven', reason: f.reason };
      else if (proved(chosenF) && f.refreshError !== null && chosenF.refreshError === null) reason = { kind: 'silent', lastBlock: f.lastBlock };
      else if (proved(chosenF) && f.lastBlock === blockOf(chosenF)) reason = { kind: 'level', lastBlock: f.lastBlock };
      else reason = { kind: 'behind', lastBlock: f.lastBlock };
      return { index: i, origin: j.origin, reason };
    });
  return { index, freshness: judged[index]!.freshness, others };
}

/** The off-chain stores the app writes to and reads back. They live only in
 *  the database of the origin that received them, so they never follow the
 *  scan's failover: a signed order listed on one index is not on another.
 *  `/signed-offers` is the only such route the app uses, and every POST the
 *  app makes is a write to it. */
export const FIRST_ORIGIN_PATHS: readonly string[] = ['/signed-offers'];

export function onFirstOrigin(path: string): boolean {
  return FIRST_ORIGIN_PATHS.some((p) => path === p || path.startsWith(`${p}?`) || path.startsWith(`${p}/`));
}

type Client = IndexerClient & IndexerPoster;

/** One client per origin: its scan reads go to that origin; the off-chain
 *  stores ({@link FIRST_ORIGIN_PATHS}) and every write go to the first. */
export function routeClients(clients: readonly Client[]): readonly Client[] {
  const first = clients[0];
  return clients.map((client, i) =>
    i === 0 || first === undefined
      ? client
      : {
          origin: client.origin,
          getJson: <T>(path: string, opts?: { timeoutMs?: number; signal?: AbortSignal }) => (onFirstOrigin(path) ? first.getJson<T>(path, opts) : client.getJson<T>(path, opts)),
          postJson: (path: string, body: unknown, opts?: { timeoutMs?: number }) => first.postJson(path, body, opts),
        },
  );
}
