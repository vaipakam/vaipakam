/**
 * Deployment epochs — the Diamond a chain's rows were indexed from
 * (#1566, Codex #2545 r1–r3).
 *
 * THE DEFECT THIS CLOSES. Offers and loans are keyed by `(chain_id, id)` and
 * the scan cursor by `(chain_id, kind)`; nothing in D1 named the Diamond the
 * rows came from. So a fresh redeploy — a NEW Diamond at a NEW deploy block on
 * the same chain — did not start a new epoch for a running indexer: the old
 * bundle's Worker kept advancing the cursor past the new deploy block until
 * the new bundle rolled out, the new Worker then resumed from that cursor and
 * skipped the interval forever, the retired Diamond's rows stayed, and their
 * ids collided with the ids the fresh Diamond restarts at. The deploy script's
 * row purge was the only enforcement — run OUTSIDE the indexer, against a
 * schema it introspected by hand, and it failed silently on the 2026-10-17
 * redeploy (its single-query introspection returns nothing on D1).
 *
 * THE RULE. `indexer_deployment` holds, per chain, the Diamond and deploy
 * block the indexer has ADOPTED. Every pass calls {@link adoptDeployment}
 * before it reads its cursor, and scans only if {@link isAdoptedEpoch}:
 *
 *   - no row            → record the bundle's Diamond as adopted BLIND
 *                         (`adopted_blind = 1`); reset NOTHING. There is no
 *                         prior record to compare, so there is no way to tell
 *                         which Diamond the existing rows came from. A deploy
 *                         that retires a Diamond SEEDS it (the deploy scripts
 *                         do, between migration apply and publish — see
 *                         `scripts/lib/retiredDeploymentSeed.mjs`); the seed
 *                         may correct a blind record, and the next pass does
 *                         the rest.
 *   - same Diamond      → nothing to do (compared case-insensitively — the
 *                         bundle carries checksummed addresses, a hand-written
 *                         row may not).
 *   - OLDER deployment  → REFUSED: a Worker built from a stale branch names a
 *                         Diamond deployed before the adopted one. A new
 *                         epoch only moves forward; the pass does not scan.
 *   - different, newer  → a NEW EPOCH: claim it with a conditional UPDATE
 *                         (one winner), then in ONE batch delete this chain's
 *                         rows from every chain-scoped table (see below) and
 *                         clear `reset_pending` — every statement of that
 *                         batch is guarded by the claim (chain, Diamond,
 *                         deploy block, flag still set), so a pass whose claim
 *                         was overtaken by a later deployment deletes nothing
 *                         and is told so. A pass that dies between claim and
 *                         batch leaves the flag set; the next pass under the
 *                         same Diamond finishes the reset. The cursor rows go
 *                         with the rest, so the scan that follows reseeds from
 *                         `deployBlock - 1` exactly as a cold start does.
 *
 * WHICH TABLES. Schema-aware, not a hand-kept list, and found in ONE query:
 * every table whose DDL in `sqlite_master` declares a `chain_id` column, MINUS
 * the user-owned tables `diamondEpochKeep.json` names and the record itself.
 * One query because a pass has a 50-query D1 budget (`subrequestBudget.ts`)
 * and a per-table `pragma_table_info` walk alone would spend it; the test
 * suite pins the one-query answer to a per-table pragma oracle on the real
 * schema, so a DDL comment that merely mentions the column cannot drift in
 * unnoticed. The default is therefore RESET: a chain-scoped table added
 * tomorrow is cleared with the others unless someone writes down why its rows
 * are the user's and not the chain's.
 *
 * The user-owned exception is deliberately narrow. `notify_state` and
 * `pre_grace_notify_state` are born off-chain for RESTORE purposes (they are
 * archived nightly), but they are keyed by loan id: a dedupe row left over
 * from a retired Diamond would SUPPRESS the first alert on a fresh loan that
 * reuses the id. Restore treatment and epoch treatment are different axes.
 */
import { REPLAY_BEGINS_SQL, replayBeginsBinds } from './replayState';
import { REPLAY_DEPLOYMENT, REPLAY_REBUILD, RESET_DIAMOND_CHANGE, RESET_REBUILD } from '@vaipakam/lib/indexReplay';
import keep from './diamondEpochKeep.json';
import rebuildDecisions from './reorgRebuildDecisions.json';

/** The D1 surface this module uses; the sqlite test adapter provides the same. */
export interface EpochDb {
  prepare(sql: string): {
    bind(...args: unknown[]): {
      first<T = unknown>(): Promise<T | null>;
      all<T = unknown>(): Promise<{ results?: T[] }>;
      run(): Promise<{ meta?: { changes?: number } }>;
    };
    first<T = unknown>(): Promise<T | null>;
    all<T = unknown>(): Promise<{ results?: T[] }>;
  };
  batch(statements: unknown[]): Promise<unknown>;
}

/** Tables a Diamond change on a chain leaves alone, with the reason each is the user's. */
export const KEEP_ON_DIAMOND_CHANGE: Readonly<Record<string, string>> = keep.keep;

/** A column value a rebuild writes on a row it does not delete. */
type RebuildSet = Record<string, string | number | null>;

/** What a reorg REBUILD does with one chain-scoped table, and why. */
export type RebuildDecision =
  | { do: 'keep'; reason: string }
  /** Delete the chain's rows, except those whose `keepWhereNull` column is null. */
  | { do: 'clear'; reason: string; keepWhereNull?: string }
  /** Keep the row, set to the mark its owner reads as "start again". */
  | { do: 'restart'; reason: string; set: RebuildSet }
  | ({ do: 'project' } & RebuildProjection);

export interface RebuildProjection {
  reason: string;
  set: RebuildSet;
  pendingThrough: string;
  touch: string;
}

/**
 * A rebuild replays the SAME Diamond (#3411), so it clears only what that
 * replay, or the pass that owns the table, writes again: a queued signed
 * step, a lock request or the record of who was already told would otherwise
 * be lost for good. Every chain-scoped table that
 * {@link KEEP_ON_DIAMOND_CHANGE} does not already keep has its own decision
 * and reason in the JSON; `scripts/check-table-classification.mjs` refuses a
 * table without one.
 */
export const REBUILD_DECISIONS = rebuildDecisions.decisions as Readonly<Record<string, RebuildDecision>>;

/** The tables with one kind of decision, with their entries. */
function decided<K extends RebuildDecision['do']>(kind: K): Record<string, Extract<RebuildDecision, { do: K }>> {
  return Object.fromEntries(Object.entries(REBUILD_DECISIONS).filter(([, d]) => d.do === kind)) as Record<
    string,
    Extract<RebuildDecision, { do: K }>
  >;
}

/**
 * Hybrid tables a rebuild keeps but whose replay-maintained columns it hands
 * back to the replay: each column is set to the value the scan starts from,
 * exactly as the restore converter's `RESTORE_PROJECTIONS` does (the guard
 * holds the two equal). The replay then re-applies every fill and cancel from
 * the chain as it now is.
 */
export const PROJECT_ON_REBUILD: Readonly<Record<string, RebuildProjection>> = decided('project');

/** Tables whose row a rebuild marks for its owner to start again. */
const RESTART_ON_REBUILD = decided('restart');

/**
 * The stamp a rebuild writes on a projected row (`pendingThrough`): the height
 * the chain had been indexed to (the higher of its scan cursor and its
 * reorg-guard anchor, read before the same batch clears them), or the row's
 * existing stamp when that is higher. A second rebuild landing before the
 * first replay caught up must not LOWER a stamp: the order's fills and
 * cancels up to the first height have still not been re-read (Codex #3528 r3).
 */
const stampSql = (table: string, column: string): string => `(SELECT MAX(b) FROM (
     SELECT "${table}"."${column}" AS b
     UNION ALL SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = 'diamond'
     UNION ALL SELECT block_number FROM indexer_chain_anchor WHERE chain_id = ?))`;

/**
 * The statements that list a rebuild's projected rows again once the scan has
 * re-read their lifecycle: the stamp is cleared, and the row's `touch` column
 * bumped so the market summary recomputes its market, wherever the cursor the
 * same batch writes has reached the stamped height. For the caller to run IN
 * the cursor write's batch, so the two land together.
 */
export function releaseReplayedRows<S>(
  db: { prepare(sql: string): { bind(...args: unknown[]): S } },
  args: { chainId: number; through: bigint; nowSec: number },
): S[] {
  return Object.entries(PROJECT_ON_REBUILD).map(([t, p]) => {
    if (!IDENTIFIER.test(t) || !IDENTIFIER.test(p.pendingThrough) || !IDENTIFIER.test(p.touch)) {
      throw new Error(`reorgRebuildDecisions.json: malformed projection for ${t}`);
    }
    return db
      .prepare(
        `UPDATE "${t}" SET "${p.pendingThrough}" = NULL, "${p.touch}" = ?
          WHERE chain_id = ? AND "${p.pendingThrough}" IS NOT NULL AND "${p.pendingThrough}" <= ?`,
      )
      .bind(args.nowSec, args.chainId, Number(args.through));
  });
}

export type ResetKind = 'diamond-change' | 'rebuild';
const resetValue = (k: ResetKind): number => (k === 'rebuild' ? RESET_REBUILD : RESET_DIAMOND_CHANGE);

/** The epoch record itself carries `chain_id`; it is what the reset is ABOUT, never what it clears. */
const EPOCH_RECORD_TABLE = 'indexer_deployment';

export interface DeploymentRecord {
  chainId: number;
  diamond: string;
  deployBlock: number;
  adoptedAt: number;
  resetPending: boolean;
  /** Which reset the set flag asks for; null when none is pending. */
  resetKind: ResetKind | null;
  /** Recorded by a first adoption with no prior record: nothing was reset, and a retired-Diamond seed may still correct it. */
  adoptedBlind: boolean;
}

export type AdoptOutcome =
  | { outcome: 'first' }
  | { outcome: 'same' }
  | { outcome: 'reset'; previous: string; tables: string[] }
  | { outcome: 'reset-resumed'; kind: ResetKind; tables: string[] }
  /** Another pass adopted a DIFFERENT Diamond between this pass's read and its claim (or overtook its reset). */
  | { outcome: 'raced'; adopted: string }
  /** The bundle names a Diamond deployed BEFORE the adopted one: a stale build, never a new epoch. */
  | { outcome: 'refused-older'; adopted: string; adoptedDeployBlock: number };

/**
 * Whether the pass that got this outcome may scan: only when ITS Diamond is
 * the adopted epoch and no reset is pending. A pass refused as stale, or one
 * that lost the claim to a different Diamond, must return without scanning —
 * it would read the retired or losing Diamond, repopulate rows after the
 * reset and advance the shared cursor (Codex #2545 r2 P1).
 */
export function isAdoptedEpoch(r: AdoptOutcome): boolean {
  return r.outcome === 'first' || r.outcome === 'same' || r.outcome === 'reset' || r.outcome === 'reset-resumed';
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The adopted deployment for a chain, or null before the first pass records one. */
export async function readAdoptedDeployment(db: EpochDb, chainId: number): Promise<DeploymentRecord | null> {
  const row = await db
    .prepare(
      `SELECT diamond, deploy_block, adopted_at, reset_pending, adopted_blind FROM indexer_deployment WHERE chain_id = ?`,
    )
    .bind(chainId)
    .first<{ diamond: string; deploy_block: number; adopted_at: number; reset_pending: number; adopted_blind: number }>();
  if (!row) return null;
  return {
    chainId,
    diamond: row.diamond,
    deployBlock: row.deploy_block,
    adoptedAt: row.adopted_at,
    resetPending: row.reset_pending !== 0,
    // Any other non-zero value is read as the FULL reset: the safe direction.
    resetKind: row.reset_pending === 0 ? null : row.reset_pending === RESET_REBUILD ? 'rebuild' : 'diamond-change',
    adoptedBlind: row.adopted_blind !== 0,
  };
}

/**
 * Every table carrying a `chain_id` column, by name, sorted — in ONE query.
 * The DDL text in `sqlite_master` is matched on a `chain_id` token bounded by
 * non-identifier characters, which is how a column declaration appears
 * (`  chain_id INTEGER …`) and how `source_chain_id` or `chain_ids` do not.
 * Tooling tables (`d1_migrations`, `sqlite_sequence`, `_cf_KV`) carry no such
 * column and are excluded by name as well. `deploymentEpoch.test.ts` pins
 * this answer to a per-table `pragma_table_info` oracle on the real schema.
 */
export async function listChainScopedTables(db: EpochDb): Promise<string[]> {
  const tables = await db
    .prepare(
      `SELECT name FROM sqlite_master
        WHERE type = 'table'
          AND name NOT LIKE 'sqlite_%'
          AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'
          AND name <> 'd1_migrations'
          AND sql GLOB '*[^a-zA-Z0-9_]chain_id[^a-zA-Z0-9_]*'
        ORDER BY name`,
    )
    .all<{ name: string }>();
  return (tables.results ?? []).map((t) => t.name);
}

/** The chain-scoped tables a Diamond change resets: every one with `chain_id`, minus the record and the keep list. */
export async function listTablesResetOnDiamondChange(db: EpochDb): Promise<string[]> {
  return (await listChainScopedTables(db)).filter(
    (t) => t !== EPOCH_RECORD_TABLE && !Object.hasOwn(KEEP_ON_DIAMOND_CHANGE, t),
  );
}

/**
 * The chain-scoped tables a reorg rebuild DELETES from: the Diamond-change set
 * minus every table {@link REBUILD_DECISIONS} keeps, restarts or projects.
 */
export async function listTablesResetOnRebuild(db: EpochDb): Promise<string[]> {
  return (await listTablesResetOnDiamondChange(db)).filter(
    (t) => !Object.hasOwn(REBUILD_DECISIONS, t) || REBUILD_DECISIONS[t]!.do === 'clear',
  );
}

/** What a pass claimed when it marked the epoch: every reset statement is guarded by it. */
export interface EpochClaim {
  chainId: number;
  diamond: string;
  deployBlock: number;
  /** Which reset the claim is; the guard matches the flag's value, so a Diamond change claimed over a pending rebuild runs in full. Default: a Diamond change. */
  kind?: ResetKind;
}

const IDENTIFIER = /^[a-z][a-z0-9_]*$/;

/**
 * Delete one chain's rows from every reset table and clear the pending flag,
 * atomically and ONLY IF the claim still holds. One D1 batch is one
 * transaction; every DELETE carries the ownership predicate (the record still
 * names this claim's Diamond and deploy block with the flag set), so a claim
 * overtaken by a later deployment deletes nothing — the final UPDATE's change
 * count says whether this pass owned the reset (Codex #2545 r3 P1).
 */
export async function resetChainAs(
  db: EpochDb,
  claim: EpochClaim,
): Promise<{ owned: boolean; tables: string[]; projected: string[] }> {
  const { chainId, diamond, deployBlock } = claim;
  const kind = claim.kind ?? 'diamond-change';
  const flag = resetValue(kind);
  const tables = kind === 'rebuild' ? await listTablesResetOnRebuild(db) : await listTablesResetOnDiamondChange(db);
  const owns =
    `EXISTS (SELECT 1 FROM indexer_deployment d
              WHERE d.chain_id = ? AND lower(d.diamond) = lower(?) AND d.deploy_block = ? AND d.reset_pending = ?)`;
  // A rebuild hands each kept hybrid table's replay-maintained columns back to
  // the replay, under the same ownership guard as the deletes, and stamps each
  // row with the height the chain had been indexed to, so no reader lists it
  // as live before the replay has re-read its lifecycle (Codex #3528 r2).
  // These run FIRST: the stamp reads the cursor and the anchor the deletes
  // below remove.
  const statements: unknown[] = [];
  const projected: string[] = [];
  if (kind === 'rebuild') {
    for (const [t, p] of Object.entries(PROJECT_ON_REBUILD)) {
      const cols = Object.keys(p.set);
      if (
        !IDENTIFIER.test(t) ||
        cols.length === 0 ||
        !cols.every((c) => IDENTIFIER.test(c)) ||
        !IDENTIFIER.test(p.pendingThrough)
      ) {
        throw new Error(`reorgRebuildDecisions.json: malformed projection for ${t}`);
      }
      statements.push(
        db
          .prepare(
            `UPDATE "${t}" SET ${cols.map((c) => `"${c}" = ?`).join(', ')}, "${p.pendingThrough}" = ${stampSql(t, p.pendingThrough)}
              WHERE chain_id = ? AND ${owns}`,
          )
          .bind(...cols.map((c) => p.set[c]), chainId, chainId, chainId, chainId, diamond, deployBlock, flag),
      );
      projected.push(t);
    }
    // A position a pass keeps over the cleared rows may name a replaced block:
    // the row is kept, marked for that pass to start again. A pass that has
    // written no row yet has none to mark.
    for (const [t, r] of Object.entries(RESTART_ON_REBUILD)) {
      const cols = Object.keys(r.set);
      if (!IDENTIFIER.test(t) || cols.length === 0 || !cols.every((c) => IDENTIFIER.test(c))) {
        throw new Error(`reorgRebuildDecisions.json: malformed restart for ${t}`);
      }
      statements.push(
        db
          .prepare(`UPDATE "${t}" SET ${cols.map((c) => `"${c}" = ?`).join(', ')} WHERE chain_id = ? AND ${owns}`)
          .bind(...cols.map((c) => r.set[c]), chainId, chainId, diamond, deployBlock, flag),
      );
    }
  }
  for (const t of tables) {
    const d = kind === 'rebuild' && Object.hasOwn(REBUILD_DECISIONS, t) ? REBUILD_DECISIONS[t]! : null;
    const kept = d?.do === 'clear' ? d.keepWhereNull : undefined;
    if (kept !== undefined && !IDENTIFIER.test(kept)) throw new Error(`reorgRebuildDecisions.json: malformed keepWhereNull for ${t}`);
    statements.push(
      db
        .prepare(`DELETE FROM "${t}" WHERE chain_id = ?${kept === undefined ? '' : ` AND "${kept}" IS NOT NULL`} AND ${owns}`)
        .bind(chainId, chainId, diamond, deployBlock, flag),
    );
  }
  statements.push(
    db
      .prepare(
        `UPDATE indexer_deployment SET reset_pending = 0, adopted_blind = 0
          WHERE chain_id = ? AND lower(diamond) = lower(?) AND deploy_block = ? AND reset_pending = ?`,
      )
      .bind(chainId, diamond, deployBlock, flag),
  );
  const results = (await db.batch(statements)) as Array<{ meta?: { changes?: number } }> | undefined;
  const completion = Array.isArray(results) ? results[results.length - 1] : undefined;
  const owned = (completion?.meta?.changes ?? 0) === 1;
  return { owned, tables, projected };
}

/**
 * Ask for the adopted epoch's rows to be rebuilt, without a Diamond change
 * (#3411, the reorg guard).
 *
 * Sets `reset_pending` to {@link RESET_REBUILD} on the adopted record, guarded
 * on the Diamond the caller believes is adopted and on no reset already
 * pending. A rebuild is the narrower reset: it keeps what no replay restores
 * (the user's signed orders, queued steps, alert settings and dedupe, tickets)
 * and clears only what is written again ({@link REBUILD_DECISIONS}). It deletes
 * nothing itself: the NEXT pass's {@link adoptDeployment} finds the same
 * Diamond with the flag set and finishes the reset under the same claim, with
 * a fresh invocation's whole D1 budget, exactly as it finishes one a dying
 * pass left behind. So a rebuild and an interrupted Diamond change share one
 * path, and nothing here can half-delete a chain.
 *
 * Returns whether this call set the flag (false when the record names a
 * different Diamond, or a reset is already pending).
 */
export async function requestChainRebuild(
  db: EpochDb,
  args: { chainId: number; diamond: string; nowSec?: number },
): Promise<boolean> {
  const r = await db
    .prepare(
      `UPDATE indexer_deployment SET reset_pending = ?, replay_reason = ?, ${REPLAY_BEGINS_SQL}
        WHERE chain_id = ? AND lower(diamond) = lower(?) AND reset_pending = 0`,
    )
    .bind(RESET_REBUILD, REPLAY_REBUILD, ...replayBeginsBinds(args.nowSec ?? Math.floor(Date.now() / 1000)), args.chainId, args.diamond)
    .run();
  return (r.meta?.changes ?? 0) === 1;
}

/**
 * Adopt the bundle's deployment for a chain, resetting the chain's rows when
 * the Diamond changed. Call at the top of every pass, before the cursor read
 * and before any write; scan only if {@link isAdoptedEpoch}. Cheap on the
 * steady state: one SELECT.
 */
export async function adoptDeployment(
  db: EpochDb,
  args: { chainId: number; diamond: string; deployBlock: bigint | number; nowSec?: number },
): Promise<AdoptOutcome> {
  const { chainId, diamond } = args;
  const deployBlock = Number(args.deployBlock);
  const nowSec = args.nowSec ?? Math.floor(Date.now() / 1000);
  const current = await readAdoptedDeployment(db, chainId);

  if (current === null) {
    const inserted = await db
      .prepare(
        `INSERT INTO indexer_deployment (chain_id, diamond, deploy_block, adopted_at, reset_pending, adopted_blind, replay_reason, replay_started_at, replay_waits_since)
         VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?)
         ON CONFLICT(chain_id) DO NOTHING`,
      )
      .bind(chainId, diamond, deployBlock, nowSec, REPLAY_DEPLOYMENT, nowSec, nowSec)
      .run();
    if ((inserted.meta?.changes ?? 0) === 1) return { outcome: 'first' };
    // Two isolates read an empty table; only one insert lands. The loser is
    // adopted only if the winner recorded ITS Diamond (a sibling pass of the
    // same bundle); a different Diamond means this pass must not scan
    // (Codex #2545 r4 P1).
    const now = await readAdoptedDeployment(db, chainId);
    if (now !== null && same(now.diamond, diamond) && !now.resetPending) return { outcome: 'first' };
    return { outcome: 'raced', adopted: now?.diamond ?? '(none)' };
  }

  if (same(current.diamond, diamond)) {
    if (!current.resetPending) return { outcome: 'same' };
    // A prior pass under this Diamond marked the epoch and died before its
    // batch landed: finish it, under the same claim.
    const kind = current.resetKind ?? 'diamond-change';
    const r = await resetChainAs(db, { chainId, diamond: current.diamond, deployBlock: current.deployBlock, kind });
    if (r.owned) return { outcome: 'reset-resumed', kind, tables: r.tables };
    const now = await readAdoptedDeployment(db, chainId);
    return { outcome: 'raced', adopted: now?.diamond ?? '(none)' };
  }

  // A new epoch only ever moves FORWARD, and strictly so. A Worker built from
  // a stale branch carries a bundle naming an OLDER deployment than the one
  // adopted; letting it "adopt" would wipe a live chain's index for a Diamond
  // that was retired. Two DIFFERENT Diamonds deployed in the SAME block (a
  // fast L2 can do that) have no ordering the artifact can express, so the
  // one adopted first keeps the epoch and the other is refused too — the
  // alternative is two bundles resetting each other's rows indefinitely
  // (Codex #2545 r4 P1). The reset is reserved for a Diamond deployed in a
  // later block than the adopted one; a refused pass does not scan.
  if (deployBlock <= current.deployBlock) {
    return { outcome: 'refused-older', adopted: current.diamond, adoptedDeployBlock: current.deployBlock };
  }

  // A different Diamond: claim the epoch with a conditional write so that two
  // concurrent passes cannot both own the reset — only the one whose UPDATE
  // changed a row proceeds; the other re-reads the record.
  const claimed = await db
    .prepare(
      `UPDATE indexer_deployment
          SET diamond = ?, deploy_block = ?, adopted_at = ?, reset_pending = 1, adopted_blind = 0,
              replay_reason = ?, ${REPLAY_BEGINS_SQL}
        WHERE chain_id = ? AND lower(diamond) = lower(?)`,
    )
    .bind(diamond, deployBlock, nowSec, REPLAY_DEPLOYMENT, ...replayBeginsBinds(nowSec), chainId, current.diamond)
    .run();
  if ((claimed.meta?.changes ?? 0) === 0) {
    // The record moved under us. If a sibling pass of THIS bundle won, its
    // Diamond is ours and the epoch is adopted; otherwise a different
    // Diamond holds it and this pass must not scan.
    const now = await readAdoptedDeployment(db, chainId);
    if (now !== null && same(now.diamond, diamond) && !now.resetPending) return { outcome: 'same' };
    return { outcome: 'raced', adopted: now?.diamond ?? '(none)' };
  }
  const r = await resetChainAs(db, { chainId, diamond, deployBlock });
  if (r.owned) return { outcome: 'reset', previous: current.diamond, tables: r.tables };
  // A later deployment overtook this claim between the claim and the batch:
  // the guarded batch deleted nothing, and this pass must not scan.
  const now = await readAdoptedDeployment(db, chainId);
  return { outcome: 'raced', adopted: now?.diamond ?? '(none)' };
}

/** One line for the pass log; silent on the steady state. */
export function describeAdoption(chainId: number, diamond: string, deployBlock: bigint | number, r: AdoptOutcome): string | null {
  switch (r.outcome) {
    case 'same':
      return null;
    case 'first':
      return (
        `[deploymentEpoch] chain ${chainId}: adopted Diamond ${diamond} (deploy block ${deployBlock}) blind — ` +
        `first record, no reset; seed the retired Diamond if rows predate it`
      );
    case 'reset':
      return (
        `[deploymentEpoch] chain ${chainId}: Diamond changed ${r.previous} → ${diamond} (deploy block ${deployBlock}); ` +
        `reset ${r.tables.length} chain-scoped table(s): ${r.tables.join(' ')}`
      );
    case 'reset-resumed':
      return (
        r.kind === 'rebuild'
          ? `[deploymentEpoch] chain ${chainId}: rebuilt Diamond ${diamond}'s rows after a reorganisation — cleared ` +
            `${r.tables.length} table(s), kept what no replay restores; the scan replays from the deploy block`
          : `[deploymentEpoch] chain ${chainId}: finished an interrupted Diamond-change reset for ${diamond} (${r.tables.length} table(s))`
      );
    case 'raced':
      return `[deploymentEpoch] chain ${chainId}: another pass adopted Diamond ${r.adopted} while this one (${diamond}) was claiming — not scanning`;
    case 'refused-older':
      return (
        `[deploymentEpoch] chain ${chainId}: REFUSED to adopt Diamond ${diamond} (deploy block ${deployBlock}) — ` +
        `the adopted ${r.adopted} was deployed later (block ${r.adoptedDeployBlock}); this build carries a stale bundle`
      );
  }
}
