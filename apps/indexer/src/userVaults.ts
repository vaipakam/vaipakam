/**
 * Each account's vault, as the Diamond's factory recorded it, and the emitter
 * check for the events a vault emits (VLT-600, VLT-602, VLT-641, VLT-420;
 * keeper #3797 / #4028 root fix).
 *
 * A protected account's own vault emits the protection and recovery events
 * (`VaultProtection` / `VaultRecovery`): a signer or allowlist change
 * requested, a setting requested, a recovery claim, a lock, a replacement
 * proposed. The Diamond never emits them, so the scan reads them by topic
 * alone (`vaultEventScan.ts`) — and anyone can emit the same topics from
 * a contract of their own. So a vault-emitted log is kept only when its
 * EMITTER is the vault the factory created for the log's ACCOUNT (the first
 * indexed topic of every one of these events), and that creation came before
 * the log.
 *
 * The record is `user_vaults` (migration 0145), written from the Diamond's
 * own `UserVaultCreated(user, proxy)`:
 *  - by the scan, for every block it processes (`recordUserVaults`), before
 *    the block's vault-emitted logs are checked, so a vault created and used
 *    in one block is found;
 *  - for history below the cursor, by a bounded seed from `activity_events`
 *    (`seedUserVaults`), which already holds every `UserVaultCreated` the
 *    scan ever recorded.
 *
 * NO CHAIN READ, NO CAP. The check is one D1 query per block that carries
 * vault-emitted logs. Until the seed is complete the record may be missing
 * an older vault, so the scan does not check such a block at all: it stops
 * before it and the cursor holds there (`VaultRecordIncomplete`), never
 * dropping a log for want of a record. Once the seed is complete a log whose
 * account has no earlier record, or whose emitter is not the recorded vault,
 * is rejected: it is counted, never written.
 *
 * A kept row is a HINT. Whoever acts on it still reads the vault's state.
 */
import type { Cost } from './subrequestBudget';
import type { SeedMark } from './seedMarks';

/** The cursor kind that marks a chain's `user_vaults` as seeded from history. */
export const USER_VAULT_SEED_CURSOR_KIND = 'user_vaults_seed';
/** The seed's progress between passes: the last block whose
 *  `UserVaultCreated` rows are all replayed. Removed with the mark. */
export const USER_VAULT_SEED_PROGRESS_KIND = 'user_vaults_seed_progress';
/** `UserVaultCreated` rows replayed in one seed step at most. */
export const USER_VAULT_SEED_PAGE = 500;
/**
 * One seed step at most: the marks read, the page read, one more read when a
 * whole page falls in one block, and the write batch (rows, then the mark and
 * the progress removal, or the progress).
 */
export const USER_VAULT_SEED_PASS_COST: Cost = { external: 0, d1Queries: 6 };

interface Statement {
  bind(...values: unknown[]): Statement;
  all<T = unknown>(): Promise<{ results?: T[] }>;
}
export interface UserVaultDb {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<unknown[]>;
}

/** One `UserVaultCreated` as a row. */
export interface UserVaultRow {
  account: string;
  vault: string;
  blockNumber: number;
  logIndex: number;
}

interface CreatedLog {
  eventName: string;
  args: unknown;
  blockNumber: bigint | number;
  logIndex: number;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO = '0x0000000000000000000000000000000000000000';

/** The `UserVaultCreated` logs among `logs`, as rows. */
export function userVaultRows(logs: readonly CreatedLog[]): UserVaultRow[] {
  const out: UserVaultRow[] = [];
  for (const log of logs) {
    if (log.eventName !== 'UserVaultCreated') continue;
    const a = (log.args ?? {}) as { user?: unknown; proxy?: unknown };
    if (typeof a.user !== 'string' || typeof a.proxy !== 'string') continue;
    if (!ADDRESS.test(a.user) || !ADDRESS.test(a.proxy)) continue;
    const account = a.user.toLowerCase();
    const vault = a.proxy.toLowerCase();
    if (account === ZERO || vault === ZERO) continue;
    out.push({ account, vault, blockNumber: Number(log.blockNumber), logIndex: log.logIndex });
  }
  return out;
}

/**
 * The one write: every row in ONE statement (a bound JSON array read through
 * `json_each`). The FIRST record of an account stands: a vault's account never
 * changes, so a later row for the same account is ignored, and a replayed row
 * changes nothing.
 */
const INSERT_ROWS = `INSERT INTO user_vaults (chain_id, account, vault, block_number, log_index)
  SELECT ?, json_extract(value, '$.account'), json_extract(value, '$.vault'),
         json_extract(value, '$.blockNumber'), json_extract(value, '$.logIndex')
    FROM json_each(?)
  WHERE true
  ON CONFLICT (chain_id, account) DO NOTHING`;

function insertRows(db: UserVaultDb, chainId: number, rows: readonly UserVaultRow[]): Statement {
  return db.prepare(INSERT_ROWS).bind(chainId, JSON.stringify(rows));
}

/** Record the `UserVaultCreated` logs of one block. Returns the rows offered. */
export async function recordUserVaults(db: UserVaultDb, chainId: number, logs: readonly CreatedLog[]): Promise<number> {
  const rows = userVaultRows(logs);
  if (rows.length === 0) return 0;
  await db.batch([insertRows(db, chainId, rows)]);
  return rows.length;
}

/** What one seed call did. */
export type UserVaultSeedStep =
  | { state: 'seeded' }
  | { state: 'progress'; replayed: number; through: number }
  | { state: 'done'; replayed: number };

interface SeedEventRow {
  block_number: number;
  log_index: number;
  args_json: string;
}

/**
 * Seed `user_vaults` from the `UserVaultCreated` rows `activity_events`
 * already holds, up to the scan cursor `through`, one bounded step per call.
 * Same shape as the rental seed (`rentalRights.ts`): progress is always a
 * whole block, a page inside one block reads that block whole, a failed call
 * resumes where the last good one stopped, and replaying a row changes
 * nothing. The mark is written by the call that reaches `through`, in the
 * same batch as its rows; blocks above `through` are the scan's.
 */
export async function seedUserVaults(
  db: UserVaultDb,
  chainId: number,
  through: number,
  now: number,
  knownMarks?: readonly SeedMark[],
): Promise<UserVaultSeedStep> {
  // The pass reads every seed's marks in one query and hands them in
  // (`readSeedMarks`); a caller without them pays this read itself.
  const marks =
    knownMarks ??
    ((
      await db
        .prepare('SELECT kind, last_block FROM indexer_cursor WHERE chain_id = ? AND kind IN (?, ?)')
        .bind(chainId, USER_VAULT_SEED_CURSOR_KIND, USER_VAULT_SEED_PROGRESS_KIND)
        .all<SeedMark>()
    ).results ?? []);
  if (marks.some((m) => m.kind === USER_VAULT_SEED_CURSOR_KIND)) return { state: 'seeded' };
  const progressRow = marks.find((m) => m.kind === USER_VAULT_SEED_PROGRESS_KIND);
  const after = progressRow?.last_block ?? -1;

  const page =
    (
      await db
        .prepare(
          `SELECT block_number, log_index, args_json FROM activity_events
            WHERE chain_id = ? AND kind = 'UserVaultCreated' AND block_number > ? AND block_number <= ?
            ORDER BY block_number, log_index
            LIMIT ?`,
        )
        .bind(chainId, after, through, USER_VAULT_SEED_PAGE)
        .all<SeedEventRow>()
    ).results ?? [];
  const done = page.length < USER_VAULT_SEED_PAGE;
  let rows = page;
  let reached = through;
  if (!done) {
    const last = page[page.length - 1].block_number;
    rows = page.filter((r) => r.block_number < last);
    if (rows.length === 0) {
      rows =
        (
          await db
            .prepare(
              `SELECT block_number, log_index, args_json FROM activity_events
                WHERE chain_id = ? AND kind = 'UserVaultCreated' AND block_number = ?
                ORDER BY log_index`,
            )
            .bind(chainId, last)
            .all<SeedEventRow>()
        ).results ?? [];
    }
    reached = rows[rows.length - 1].block_number;
  }

  const mapped = userVaultRows(
    rows.map((r) => ({
      eventName: 'UserVaultCreated',
      args: JSON.parse(r.args_json) as unknown,
      blockNumber: r.block_number,
      logIndex: r.log_index,
    })),
  );
  const writes: Statement[] = mapped.length > 0 ? [insertRows(db, chainId, mapped)] : [];
  if (done) {
    writes.push(
      db
        .prepare(
          `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (chain_id, kind) DO NOTHING`,
        )
        .bind(chainId, USER_VAULT_SEED_CURSOR_KIND, through, now),
    );
    if (progressRow) {
      writes.push(
        db.prepare('DELETE FROM indexer_cursor WHERE chain_id = ? AND kind = ?').bind(chainId, USER_VAULT_SEED_PROGRESS_KIND),
      );
    }
  } else {
    writes.push(
      db
        .prepare(
          `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (chain_id, kind) DO UPDATE SET
             last_block = excluded.last_block, updated_at = excluded.updated_at
           WHERE excluded.last_block > indexer_cursor.last_block`,
        )
        .bind(chainId, USER_VAULT_SEED_PROGRESS_KIND, reached, now),
    );
  }
  await db.batch(writes);
  return done ? { state: 'done', replayed: rows.length } : { state: 'progress', replayed: rows.length, through: reached };
}

/** Thrown by the scan for a block it must not check yet: the record may be
 *  missing an older vault until the seed completes. The block is not
 *  processed; the cursor holds below it. */
export class VaultRecordIncomplete extends Error {
  constructor(readonly blockNumber: bigint) {
    super(`vault record not yet complete; block ${blockNumber} waits`);
  }
}

/** A vault-emitted log as the check reads it. */
export interface VaultEmittedLog {
  /** The log's first indexed topic: the account whose vault emitted it. */
  account: string;
  /** The log's emitter, lower-case. */
  emitter: string;
  blockNumber: bigint;
  logIndex: number;
}

/** The recorded vaults of `accounts` (lower-case), in one query. */
export async function readUserVaults(
  db: UserVaultDb,
  chainId: number,
  accounts: readonly string[],
): Promise<Map<string, UserVaultRow>> {
  const out = new Map<string, UserVaultRow>();
  if (accounts.length === 0) return out;
  const rows =
    (
      await db
        .prepare(
          `SELECT account, vault, block_number, log_index FROM user_vaults
            WHERE chain_id = ? AND account IN (SELECT value FROM json_each(?))`,
        )
        .bind(chainId, JSON.stringify([...new Set(accounts)]))
        .all<{ account: string; vault: string; block_number: number; log_index: number }>()
    ).results ?? [];
  for (const r of rows) {
    out.set(r.account, { account: r.account, vault: r.vault, blockNumber: r.block_number, logIndex: r.log_index });
  }
  return out;
}

/**
 * Split one block's vault-emitted logs by the record: kept when the emitter is
 * the account's recorded vault and that record is earlier in the chain than
 * the log; rejected otherwise. Only valid once the record is complete below
 * the block (the seed done, and this block's own `UserVaultCreated` rows
 * recorded first).
 */
export function checkVaultEmitters<T extends VaultEmittedLog>(
  logs: readonly T[],
  record: ReadonlyMap<string, UserVaultRow>,
): { kept: T[]; rejected: number } {
  const kept: T[] = [];
  let rejected = 0;
  for (const log of logs) {
    const r = record.get(log.account);
    const earlier =
      r !== undefined &&
      (BigInt(r.blockNumber) < log.blockNumber || (BigInt(r.blockNumber) === log.blockNumber && r.logIndex < log.logIndex));
    if (r !== undefined && earlier && r.vault === log.emitter) kept.push(log);
    else rejected++;
  }
  return { kept, rejected };
}
