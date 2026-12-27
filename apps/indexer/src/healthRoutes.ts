/**
 * `GET /health/ingest` — whether scheduled ingest is advancing, and if not,
 * the one cause this Worker can name on its own behalf (#2469).
 *
 * WHY THIS EXISTS. A stalled ingest is silent. The schema gate
 * (schemaGate.ts) declines every scheduled tick until this build's
 * migrations are applied, and it says so — in the Worker's logs, which
 * nobody reads until a user reports a stale screen. That is what happened
 * when Workers Builds published a build ahead of migration 0056: the gate
 * did exactly its job, and the stall still went unnoticed. This route puts
 * the same facts where a prober outside the Worker can read them.
 *
 * WHAT IT REPORTS — facts, not a verdict:
 *  - `schema`: the gate's own answer for THIS build, with the names of any
 *    missing migrations. The same `schemaGate` the cron consults, so the
 *    route and the tick cannot disagree about why work is declining.
 *  - `chains`: one entry per scanned chain — the last block the diamond
 *    cursor reached and when (unix seconds), with the age computed here so
 *    the prober's clock does not enter the arithmetic.
 *  - `configured`: the chains this deployment is configured to scan — a
 *    deployment artifact and an RPC binding present (#2498). The prober
 *    watches this set instead of keeping its own list, so activating or
 *    restoring a chain here puts it under watch with no workflow edit. It
 *    is read from the bindings without resolving a secret, and says so:
 *    a configured chain whose secret fails to resolve stays in the set,
 *    because its standing cursor is the stall the prober exists to see.
 *  - `replay` (#3733): per chain, whether the rows are being replayed
 *    after a deployment adoption or a reorg rebuild, the cursor, the safe
 *    head the last pass read and the lag in blocks. The cursor's age cannot
 *    show a replay, because a replay scans every few seconds. See
 *    replayState.ts.
 *  - `lifecycle` (#2337): per chain, how many loan-status announcements
 *    disagreed with the status diagram, the oldest of them by name, and how
 *    many loans the check tracks (and how many from initiation, the ones it
 *    checks fully). Null only before migration 0080 creates its tables. See
 *    loanLifecycleGuard.ts.
 *
 * It does NOT decide what "stale" means. The cursor advances only after a
 * scan completes and only forward (chainIndexer.ts), so its age is the
 * honest measure; the threshold depends on the cron cadence and the
 * prober's tolerance, and a chain this Worker no longer scans keeps its
 * last row forever. Both are the prober's to judge — a threshold baked in
 * here would be a claim this route cannot substantiate for every caller.
 *
 * D1 only, dispatched before `resolveEnv` (see index.ts): a health signal
 * must not depend on the Secrets Store fan-out it may be reporting on. The
 * response is never cached — a stale health answer is worse than none.
 */
import { CURSOR_KIND } from './chainIndexer';
import { schemaGate, type SchemaCheck } from './schemaGate';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { readLifecycleHealth, type LifecycleHealth } from './loanLifecycleGuard';
import { VAULT_EVENT_REFUSED_KIND, VAULT_EVENT_REJECTED_KIND } from './vaultEventScan';
import { USER_VAULT_SEED_CURSOR_KIND } from './userVaults';
import { readReplayStates, RESET_REBUILD, unknownReplayState, type ReplayState } from '@vaipakam/lib/indexReplay';

/** The narrow D1 surface this route reads. */
interface D1Like {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all<T = unknown>(): Promise<{ results?: T[] }>;
    };
    all<T = unknown>(): Promise<{ results?: T[] }>;
  };
}

/** The deployment a chain's rows were indexed from (#1566 / Codex #2545 r1). */
export interface AdoptedDeployment {
  diamond: string;
  deployBlock: number;
  /** When the indexer adopted this Diamond (unix seconds). */
  adoptedAt: number;
  /** True while a reset is claimed but its batch has not landed: a Diamond change, or a reorg rebuild (#3411). */
  resetPending: boolean;
  /** Which reset is pending: `diamond-change`, `rebuild` (the reorg guard's, which keeps rows born off chain), or null. */
  resetKind: 'diamond-change' | 'rebuild' | null;
  /** True when a first pass recorded this Diamond with nothing reset; a
   *  retired-Diamond seed may still replace it (see deploymentEpoch.ts). */
  adoptedBlind: boolean;
}

/** One scanned chain's ingest position. */
export interface ChainIngestState {
  chainId: number;
  /** Null before the first pass under migration 0063 records one. */
  deployment: AdoptedDeployment | null;
  /** The last block the diamond scan completed through; null when the chain
   *  has an adopted deployment but no cursor yet (an epoch reset cleared it
   *  and no scan has recreated it). */
  lastBlock: number | null;
  /** When the cursor last advanced (unix seconds); null as above. */
  scannedAt: number | null;
  /** `checkedAt − scannedAt`. NEGATIVE when the cursor's timestamp is ahead
   *  of this Worker's clock (a restored row, clock skew) — kept as it is
   *  rather than clamped to 0, which would report an unknown as fresh. Null
   *  when there is no cursor. */
  ageSeconds: number | null;
  /**
   * #3733 — whether the chain's rows are being replayed (and why), the
   * cursor, the safe head the last pass read and the lag between them in
   * blocks (replayState.ts). `replaying` is null and the rest unknown for a
   * chain without a deployment record or on a database before migration 0170.
   */
  replay: ReplayState;
}

/** The chains this deployment is configured to scan (#2498). */
export interface ConfiguredScanSet {
  chains: number[];
  /** What membership means, stated so a reader does not take it for more. */
  basis: string;
}

export const CONFIGURED_SCAN_BASIS =
  'a deployment artifact and an RPC binding are present; secret values are not resolved by this route';

export interface IngestHealth {
  /** When this answer was computed (unix seconds). */
  checkedAt: number;
  schema: SchemaCheck;
  chains: ChainIngestState[];
  configured: ConfiguredScanSet;
  /** The loan-status check (#2337); null before migration 0080. */
  lifecycle: LifecycleHealth | null;
  /** The events a protected account's own vault emits, read by topic and
   *  kept only when the emitter is the account's recorded vault
   *  (`vaultEventScan.ts`, `userVaults.ts`); null when it could not be read. */
  vaultEvents: VaultEventScanHealth | null;
}

/** Per chain: whether the vault record is complete, and the last rejection and refusal. */
export interface VaultEventScanHealth {
  /** What the fields mean, stated so a reader does not take more from them. */
  basis: string;
  chains: {
    chainId: number;
    /** The record of each account's vault is seeded from history. Until it
     *  is, the scan stops before the first block carrying a vault event. */
    recordSeeded: boolean;
    /** The last block holding a vault-event log whose emitter was not the
     *  account's recorded vault (counted, never written), and when. */
    lastRejected: { block: number; at: number } | null;
    /** The last range the node refused to read by topic alone, when the scan
     *  passed it. The range is read again later: see `openGaps`. */
    lastRefused: { block: number; at: number } | null;
    /** The ranges below the cursor whose vault events are still to be read:
     *  how many, the oldest, and since when. Null when there is none, so while
     *  this is set the chain's vault events are NOT complete; `'unknown'` when
     *  it could not be read. */
    openGaps: { count: number; oldest: { fromBlock: number; toBlock: number }; since: number } | null | 'unknown';
  }[];
}

export const VAULT_EVENT_SCAN_BASIS =
  'a chain is listed once its vault record is seeded or a log was rejected or a range refused; an unlisted chain has had none of these since its cursor was last reset. openGaps: the ranges whose vault events are still to be read; while it is set, that chain has vault events this record does not hold yet';

/** The open ranges, oldest first per chain; null when they cannot be read
 *  (a database before migration 0173 included). */
async function readOpenGaps(db: D1Like): Promise<{ chain_id: number; from_block: number; to_block: number; since: number }[] | null> {
  try {
    const res = await db
      .prepare('SELECT chain_id, from_block, to_block, since FROM vault_event_gap WHERE healed_at IS NULL ORDER BY chain_id, from_block')
      .all<{ chain_id: number; from_block: number; to_block: number; since: number }>();
    return res.results ?? [];
  } catch (err) {
    console.warn('[indexer] /health/ingest: open vault-event ranges not read', redactedError(err));
    return null;
  }
}

/** Read the vault-event scan's recorded state; null on a failed read. */
export async function readVaultEventScanHealth(db: D1Like): Promise<VaultEventScanHealth | null> {
  try {
    const rows =
      (
        await db
          .prepare(`SELECT chain_id, kind, last_block, updated_at FROM indexer_cursor WHERE kind IN (?, ?, ?) ORDER BY chain_id`)
          .bind(VAULT_EVENT_REJECTED_KIND, VAULT_EVENT_REFUSED_KIND, USER_VAULT_SEED_CURSOR_KIND)
          .all<{ chain_id: number; kind: string; last_block: number; updated_at: number }>()
      ).results ?? [];
    const gaps = await readOpenGaps(db);
    const byChain = new Map<number, VaultEventScanHealth['chains'][number]>();
    for (const r of rows) {
      const c = byChain.get(r.chain_id) ?? { chainId: r.chain_id, recordSeeded: false, lastRejected: null, lastRefused: null, openGaps: gaps === null ? 'unknown' as const : null };
      const at = { block: r.last_block, at: r.updated_at };
      if (r.kind === USER_VAULT_SEED_CURSOR_KIND) c.recordSeeded = true;
      else if (r.kind === VAULT_EVENT_REJECTED_KIND) c.lastRejected = at;
      else c.lastRefused = at;
      byChain.set(r.chain_id, c);
    }
    for (const g of gaps ?? []) {
      const c = byChain.get(g.chain_id) ?? { chainId: g.chain_id, recordSeeded: false, lastRejected: null, lastRefused: null, openGaps: null };
      if (c.openGaps === null) c.openGaps = { count: 0, oldest: { fromBlock: g.from_block, toBlock: g.to_block }, since: g.since };
      if (c.openGaps !== 'unknown') {
        c.openGaps.count++;
        c.openGaps.since = Math.min(c.openGaps.since, g.since);
      }
      byChain.set(g.chain_id, c);
    }
    return { basis: VAULT_EVENT_SCAN_BASIS, chains: [...byChain.values()].sort((a, b) => a.chainId - b.chainId) };
  } catch (err) {
    console.warn('[indexer] /health/ingest: vault-event scan state not read', redactedError(err));
    return null;
  }
}

/**
 * Read the ingest state. `gate` and `nowSec` are parameters so a test can
 * pin both; the route passes the Worker's singleton gate and the clock.
 */
export async function readIngestHealth(
  db: D1Like,
  configuredChains: number[],
  gate: { check(db: D1Like): Promise<SchemaCheck> } = schemaGate,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<IngestHealth> {
  const schema = await gate.check(db);
  // ONE statement, ONE snapshot (Codex #2545 r6 P2): the UNION of cursor rows
  // and deployment rows is read atomically, so an epoch reset committing
  // between two separate reads cannot pair the retired epoch's cursor with
  // the new Diamond's record. A chain is listed from its cursor OR its
  // deployment (#2545 r2 P2): right after a reset it may have a deployment
  // and no cursor yet, and is stated with null cursor fields, never omitted.
  type Row = {
    chain_id: number;
    last_block: number | null;
    updated_at: number | null;
    diamond: string | null;
    deploy_block: number | null;
    adopted_at: number | null;
    reset_pending: number | null;
    adopted_blind: number | null;
  };
  const joined =
    `SELECT c.chain_id, c.last_block, c.updated_at,
            d.diamond, d.deploy_block, d.adopted_at, d.reset_pending, d.adopted_blind
       FROM indexer_cursor c LEFT JOIN indexer_deployment d ON d.chain_id = c.chain_id
      WHERE c.kind = ?
     UNION ALL
     SELECT d.chain_id, NULL, NULL,
            d.diamond, d.deploy_block, d.adopted_at, d.reset_pending, d.adopted_blind
       FROM indexer_deployment d
      WHERE NOT EXISTS (SELECT 1 FROM indexer_cursor c WHERE c.chain_id = d.chain_id AND c.kind = ?)
      ORDER BY 1`;
  let rows: Row[];
  try {
    rows = (await db.prepare(joined).bind(CURSOR_KIND, CURSOR_KIND).all<Row>()).results ?? [];
  } catch (err) {
    // Only the KNOWN pre-migration case is tolerated: before migration 0063
    // the deployment table does not exist, and that window is exactly when
    // the schema answer above must still be served, not a 503. Any other
    // failure propagates to the route's 503, so a failed read never
    // masquerades as "no adopted epoch" (Codex #2545 r3 P2).
    if (!/no such table/i.test((err as Error).message ?? '')) throw err;
    const cursorOnly = await db
      .prepare(`SELECT chain_id, last_block, updated_at FROM indexer_cursor WHERE kind = ? ORDER BY chain_id`)
      .bind(CURSOR_KIND)
      .all<{ chain_id: number; last_block: number; updated_at: number }>();
    rows = (cursorOnly.results ?? []).map((r) => ({
      chain_id: r.chain_id,
      last_block: r.last_block,
      updated_at: r.updated_at,
      diamond: null,
      deploy_block: null,
      adopted_at: null,
      reset_pending: null,
      adopted_blind: null,
    }));
  }
  const replay = await readReplayStates(db);
  const chains: ChainIngestState[] = rows.map((r) => ({
    chainId: r.chain_id,
    lastBlock: r.last_block,
    scannedAt: r.updated_at,
    ageSeconds: r.updated_at === null ? null : nowSec - r.updated_at,
    deployment:
      r.diamond === null
        ? null
        : {
            diamond: r.diamond,
            deployBlock: r.deploy_block ?? 0,
            adoptedAt: r.adopted_at ?? 0,
            resetPending: (r.reset_pending ?? 0) !== 0,
            resetKind: !r.reset_pending ? null : r.reset_pending === RESET_REBUILD ? 'rebuild' : 'diamond-change',
            adoptedBlind: (r.adopted_blind ?? 0) !== 0,
          },
    replay: replay.get(r.chain_id) ?? { ...unknownReplayState(), cursorBlock: r.last_block },
  }));
  return {
    checkedAt: nowSec,
    schema,
    chains,
    configured: { chains: configuredChains, basis: CONFIGURED_SCAN_BASIS },
    lifecycle: await readLifecycleHealth(db),
    vaultEvents: await readVaultEventScanHealth(db),
  };
}

const HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
};

/**
 * The HTTP wrapper. A failed cursor read is a 503 naming that it failed —
 * never a 200 with an empty chain list, which a prober would read as
 * "nothing to be stale".
 */
export async function handleIngestHealth(db: D1Like, configuredChains: number[]): Promise<Response> {
  try {
    return new Response(JSON.stringify(await readIngestHealth(db, configuredChains)), { status: 200, headers: HEADERS });
  } catch (err) {
    console.error('[indexer] /health/ingest read failed', redactedError(err));
    return new Response(JSON.stringify({ error: 'ingest state could not be read' }), {
      status: 503,
      headers: HEADERS,
    });
  }
}
