/**
 * The world rail's freshness (RB-RAILS): every world figure carries the
 * block and age of the index it came from, read from the indexer's own
 * `GET /health/ingest` (per chain: the last block the scan completed
 * through and when), and the index is called stale once it has not
 * advanced for half an hour. An index is presented as current only when it
 * PROVES which protocol contract its rows came from: its adopted deployment
 * is present, is the one this build binds to, and was adopted by a reset
 * rather than blindly (no prior record to compare, so the rows' origin is
 * unknown). One with a reset still pending is a mixed index, and is said to
 * be rebuilding. Anything else short of proof is UNKNOWN, never current (a fresh testnet deploy the indexer has not adopted
 * yet, ACC-65; an indexer before its deployment record existed). So is a
 * scan time ahead of the indexer's own clock (a restored cursor,
 * clock skew), which the indexer reports as a negative age on purpose. A
 * re-read that failed after an earlier answer is disclosed on the stamp
 * beside the last answer, never swallowed into a healthy-looking stamp.
 *
 * Age alone cannot show a rebuild (#3733): an index that replays a network's
 * records scans every few seconds, so its age stays small while its lists are
 * partial. The indexer states the rebuild and its gap in blocks per chain
 * (`replay`), and that statement comes before the age. An answer that does
 * not state it (an older indexer, or a null) is unknown: it is said as
 * unknown, never as "not rebuilding", and an unknown gap is never 0.
 */

/** The subset of the indexer's answer this app reads. `schema` is the
 *  indexer's own schema gate: while it is not `current` the indexer declines
 *  every scheduled scan (apps/indexer index.ts), so the index is stopped,
 *  whatever its last cursor says. */
export interface IngestHealth {
  checkedAt: number;
  schema: { state: 'current' } | { state: 'pending'; missing: readonly string[] } | { state: 'unknown' };
  /** The chains this indexer deployment is configured to scan. A chain with
   *  rows but outside this list keeps its last cursor and never advances. */
  configured?: { chains: readonly number[] };
  chains: readonly {
    chainId: number;
    lastBlock: number | null;
    scannedAt: number | null;
    ageSeconds: number | null;
    deployment: { diamond: string; resetPending: boolean; adoptedBlind: boolean } | null;
    /** #3733: whether the chain's records are being rebuilt, and how far the
     *  scan is behind the chain. Absent from an older indexer's answer. */
    replay?: unknown;
  }[];
}

/** Why the indexer rebuilds a chain's records: it adopted a new deployment,
 *  or a reorganised block forced a replay. */
export type RebuildReason = 'deployment' | 'rebuild';

export interface ReplayStatement {
  /** null when the indexer does not say. */
  replaying: boolean | null;
  reason: RebuildReason | null;
  /** Blocks between the scan and the chain's safe head; null when unknown. */
  lagBlocks: number | null;
  /** The gap within which the indexer counts itself caught up. */
  caughtUpWithinBlocks: number | null;
}

const countOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The one reading of the indexer's `replay` statement: what it does not
 *  state, or states in another shape, is unknown. */
export function replayOf(raw: unknown): ReplayStatement {
  const r = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    replaying: typeof r.replaying === 'boolean' ? r.replaying : null,
    reason: r.reason === 'deployment' || r.reason === 'rebuild' ? r.reason : null,
    lagBlocks: countOrNull(r.lagBlocks),
    caughtUpWithinBlocks: countOrNull(r.caughtUpWithinBlocks),
  };
}

/** Half an hour without the cursor advancing is a stale-data notice. */
export const STALE_AFTER_SEC = 30 * 60;

export type Freshness =
  /** The indexer could not be read at all (not configured, unreachable). */
  | { kind: 'unavailable'; reason: string }
  /** The indexer answered but knows no cursor for this chain and build. */
  | { kind: 'unknown'; reason: string }
  /** The indexer is rebuilding this chain's records: whatever it lists may
   *  be incomplete, however recent its scan. */
  | ({
      kind: 'rebuilding';
      reason: RebuildReason | null;
      lagBlocks: number | null;
      /** True when the records being rebuilt are proved to be this build's
       *  contract's: no reset still waiting, and no blind adoption. */
      proved: boolean;
      /** null until the rebuild has a scan position with a known age. */
      position: { lastBlock: number; ageSeconds: number } | null;
    } & Disclosures)
  /** Not rebuilding, but further behind the chain than the indexer's own
   *  caught-up cut. */
  | ({ kind: 'behind'; lagBlocks: number } & Position & Disclosures)
  | ({
      kind: 'fresh' | 'stale';
      /** False when the indexer did not say whether it is rebuilding. */
      replayKnown: boolean;
    } & Position &
      Disclosures);

interface Position {
  lastBlock: number;
  scannedAt: number;
  ageSeconds: number;
}

interface Disclosures {
  /** The latest re-read failed: these figures are the last answer, aged. */
  refreshError: string | null;
  /** The indexer reports that it has stopped scanning, and why: its last
   *  cursor stands, aged, but it will not advance until this lifts. */
  halted: string | null;
}

/** True only for an index that describes this build's contract, scanned
 *  recently, is not behind and says that it is not rebuilding. Anything else
 *  carries its own sentence on the stamp, and a world list read from it is
 *  marked as possibly incomplete. */
export function indexCurrent(f: Freshness): boolean {
  return f.kind === 'fresh' && f.replayKnown && f.refreshError === null && f.halted === null;
}

/** True when the index says it holds this build's records of the chain up to
 *  its scan: only then can an empty list found through it be called empty. */
export function indexWhole(f: Freshness): boolean {
  return (f.kind === 'fresh' || f.kind === 'stale') && f.replayKnown;
}

/** True when the index answered and cannot say that: a list found through it
 *  may leave records out, so the chain is asked as well. An index that has
 *  not answered is not this case: its lists fail and say so themselves. */
export function indexMayMiss(f: Freshness): boolean {
  return f.kind !== 'unavailable' && !indexWhole(f);
}

export interface FreshnessInputs {
  health: IngestHealth | null;
  /** The failure that produced a `null` health, when there was one. */
  error: string | null;
  chainId: number;
  /** The Diamond this build binds to on the chain. */
  diamond: string;
  /** Seconds since the health answer was received (its ages have aged). */
  elapsedSec: number;
}

/** Why the index cannot be shown as describing this build's contract, or
 *  null when its deployment record proves it does. Every unproven case is a
 *  reason, never a pass: the indexer states these flags so a reader does not
 *  have to guess (apps/indexer deploymentEpoch.ts). */
export function attributionGap(deployment: IngestHealth['chains'][number]['deployment'], diamond: string): string | null {
  if (deployment === null) return 'The index does not say which protocol contract its figures came from.';
  if (deployment.diamond.toLowerCase() !== diamond.toLowerCase()) return 'The index describes a different protocol contract than this build.';
  if (deployment.adoptedBlind !== false) return 'The index cannot yet confirm its figures all came from this build\'s protocol contract.';
  return null;
}

export function freshnessOf({ health, error, chainId, diamond, elapsedSec }: FreshnessInputs): Freshness {
  if (health === null) return { kind: 'unavailable', reason: error ?? 'The index has not been read yet.' };
  const chain = health.chains.find((c) => c.chainId === chainId);
  if (!chain) return { kind: 'unknown', reason: 'The index does not scan this chain.' };
  const unattributed = attributionGap(chain.deployment, diamond);
  const replay = replayOf(chain.replay);
  const disclosures: Disclosures = { refreshError: error, halted: ingestHalt(health.schema) ?? notScanned(health.configured, chainId) };
  const deployment = chain.deployment;
  // A rebuild is said before a blind adoption or an age: a reset that waits
  // to land is one too, whatever the statement says.
  if (deployment !== null && deployment.diamond.toLowerCase() === diamond.toLowerCase() && (deployment.resetPending !== false || replay.replaying === true)) {
    const known = chain.lastBlock !== null && chain.ageSeconds !== null && chain.ageSeconds >= 0;
    return {
      kind: 'rebuilding',
      reason: replay.replaying === true ? replay.reason : null,
      lagBlocks: replay.lagBlocks,
      proved: unattributed === null && deployment.resetPending === false,
      position: known ? { lastBlock: chain.lastBlock!, ageSeconds: chain.ageSeconds! + Math.max(0, elapsedSec) } : null,
      ...disclosures,
    };
  }
  if (unattributed !== null) return { kind: 'unknown', reason: unattributed };
  if (chain.lastBlock === null || chain.scannedAt === null || chain.ageSeconds === null) {
    return { kind: 'unknown', reason: 'The index has no scan position for this chain yet.' };
  }
  if (chain.ageSeconds < 0) {
    return { kind: 'unknown', reason: "The index's scan time is ahead of its own clock, so its age cannot be told." };
  }
  const ageSeconds = chain.ageSeconds + Math.max(0, elapsedSec);
  const position: Position = { lastBlock: chain.lastBlock, scannedAt: chain.scannedAt, ageSeconds };
  if (replay.lagBlocks !== null && replay.caughtUpWithinBlocks !== null && replay.lagBlocks > replay.caughtUpWithinBlocks) {
    return { kind: 'behind', lagBlocks: replay.lagBlocks, ...position, ...disclosures };
  }
  return { kind: ageSeconds >= STALE_AFTER_SEC ? 'stale' : 'fresh', replayKnown: replay.replaying !== null, ...position, ...disclosures };
}

/** A chain the indexer keeps rows for but is no longer configured to scan:
 *  its cursor is real and will never move. An answer without the list says
 *  nothing either way (older indexers), so it is not read as a halt. */
function notScanned(configured: IngestHealth['configured'], chainId: number): string | null {
  if (!configured || configured.chains.includes(chainId)) return null;
  return 'the index is no longer configured to scan this chain';
}

/** Why the indexer has stopped scanning, from its own schema gate, or null
 *  while it scans. An answer without the field is not taken as `current`:
 *  this app only calls an index running when the index says so. */
export function ingestHalt(schema: IngestHealth['schema'] | undefined): string | null {
  if (schema?.state === 'current') return null;
  if (schema?.state === 'pending') {
    const n = schema.missing.length;
    return `the index has stopped scanning until its database is updated (${n} ${n === 1 ? 'change' : 'changes'} waiting)`;
  }
  return 'the index has stopped scanning because it cannot confirm its database is up to date';
}

/** A push-rail cursor frame newer than an ATTRIBUTED polled answer advances
 *  the stamp between polls; an older one changes nothing, and one dated ahead
 *  of the clock is not trusted to say anything about age. A failed re-read
 *  stays disclosed: a push frame proves the rail is live, not that the
 *  health route answers. */
export function withCursor(
  freshness: Freshness,
  cursor: { lastBlock: number; updatedAt: number } | null,
  nowSec: number,
): Freshness {
  if (!cursor || cursor.updatedAt > nowSec) return freshness;
  // Only an answer that already PROVED which contract the index describes
  // may be advanced: a cursor frame carries no deployment, so it can age an
  // attributed stamp forward but never stand in for the health answer. An
  // unreadable or unattributed index stays as it is, with its reason, and so
  // does one that is rebuilding or behind: a frame does not say either ended.
  if (freshness.kind !== 'fresh' && freshness.kind !== 'stale') return freshness;
  if (cursor.updatedAt <= freshness.scannedAt) return freshness;
  const ageSeconds = nowSec - cursor.updatedAt;
  return { ...freshness, kind: ageSeconds >= STALE_AFTER_SEC ? 'stale' : 'fresh', lastBlock: cursor.lastBlock, scannedAt: cursor.updatedAt, ageSeconds };
}
