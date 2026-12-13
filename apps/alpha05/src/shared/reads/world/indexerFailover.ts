/**
 * Index failover (#4427 A5): which of the build's indexer origins the world
 * rail reads.
 *
 * Each origin's own `GET /health/ingest` answer is judged by the one rule the
 * freshness stamp applies ({@link freshnessOf}): an origin is a candidate only
 * when its answer PROVES it describes this build's protocol contract on the
 * chain (fresh or stale, never unknown or unavailable). Among the candidates
 * the freshest wins: the highest scanned block, then the list order. An
 * origin that cannot prove its deployment is refused by name, with its
 * reason, never read from.
 *
 * With no candidate the rail stays on the first origin, whose own freshness
 * then says why its figures cannot be shown as current: the app never moves
 * to an origin it could not attribute.
 */
import { freshnessOf, type Freshness, type IngestHealth } from './ingestHealth';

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
  | { kind: 'level'; lastBlock: number };

export function chooseOrigin(answers: readonly OriginHealth[], chainId: number, diamond: string): OriginChoice | null {
  if (answers.length === 0) return null;
  const judged = answers.map((a) => ({ origin: a.origin, freshness: freshnessOf({ health: a.health, error: a.error, chainId, diamond, elapsedSec: a.elapsedSec }) }));
  let best = -1;
  judged.forEach((j, i) => {
    const f = j.freshness;
    if (f.kind !== 'fresh' && f.kind !== 'stale') return;
    if (best === -1) {
      best = i;
      return;
    }
    const b = judged[best]!.freshness as Extract<Freshness, { lastBlock: number }>;
    if (f.lastBlock > b.lastBlock) best = i;
  });
  const index = best === -1 ? 0 : best;
  const others = judged
    .map((j, i) => ({ j, i }))
    .filter(({ i }) => i !== index)
    .map(({ j, i }) => {
      const f = j.freshness;
      const chosenBlock = (judged[index]!.freshness as { lastBlock?: number }).lastBlock;
      const reason: OriginPassReason =
        'lastBlock' in f
          ? f.lastBlock === chosenBlock
            ? { kind: 'level', lastBlock: f.lastBlock }
            : { kind: 'behind', lastBlock: f.lastBlock }
          : { kind: 'unproven', reason: f.reason };
      return { index: i, origin: j.origin, reason };
    });
  return { index, freshness: judged[index]!.freshness, others };
}
