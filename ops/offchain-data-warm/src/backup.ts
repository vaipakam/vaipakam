/**
 * Nightly off-chain backup pipeline. Driven by the Worker's cron
 * trigger; the cron handler in `index.ts` calls
 * `runNightlyBackup(env)`.
 *
 * Output: one archive per tier due that night (daily always, monthly on
 * the 1st, yearly on 1 January), each encrypted to the committed recipient
 * public keys (`./archiveFormat`, `./recipients`) so the Worker cannot read
 * it back, and each with a manifest the backup watcher compares with the
 * archive's bytes (`scripts/backup-ledger.mjs`).
 *
 * Per the design doc §3.1, the archive carries the union of:
 *   - "Born-off-chain" D1 tables (MUST-back-up): diag_errors,
 *     diag_legal_holds, diag_legal_hold_audit.
 *   - "Re-derivable" D1 tables (kept as a performance optimisation —
 *     restore can drop these in favour of a fresh re-index): offers,
 *     loans, activity, oracle_snapshot_state, liquidity_confidence_*,
 *     current_holder.
 *   - Every object in the R2 legal-vault bucket.
 *
 * Schema-validation note: the export captures table schemas via
 * `pragma_table_info('<table>')` so a future restore that hits a schema
 * mismatch (e.g. a column was dropped in a migration after the
 * archive was created) can detect the drift cleanly instead of
 * silently re-importing into the wrong shape.
 */

import { RE_DERIVABLE_TABLES, RestoreError, judgeR2Object, judgeRows, judgeSection, legalRecordRefusal, validateR2Key } from './archiveRules.mjs';
import { PK_SCHEME, sealArchive, type ArchiveTier } from './archiveFormat';
import { sha256Hex } from './crypto';
import { recipientSetForRun } from './recipients';
import type { B2Config } from './b2';
import { putObject } from './b2';
import { MAX_ARCHIVE_BYTES } from './limits';
import { TIERS } from './tiers';
import type { Env } from './env';

interface TableExport {
  name: string;
  schema: Array<{ cid: number; name: string; type: string; notnull: number; pk: number }>;
  rowCount: number;
  rows: Array<Record<string, unknown>>;
}

interface R2Object {
  key: string;
  size: number;
  sha256: string;
  base64Body: string;
}

interface Manifest {
  version: 1;
  createdAt: string; // ISO timestamp
  schemaVersion: number; // bump when this manifest shape changes
  archive: {
    sha256: string;
    byteLength: number;
    encryption: typeof PK_SCHEME;
    /** The `set` number in backup-recipients/recipients.json. */
    recipientSet: number;
  };
  d1: {
    archive: { table: string; rowCount: number; schemaHash: string }[];
    // #1440 — the `lzAlerts` section was removed with the lz-watcher D1
    // binding. Manifests written before that date still carry it; a reader
    // must treat it as optional rather than required, which is why it is
    // dropped from the type rather than kept as an always-empty array.
  };
  r2: {
    bucket: string;
    objectCount: number;
    totalBytes: number;
  };
}

// Born-off-chain tables (MUST back up). Names verified against
// `apps/indexer/migrations/*.sql` — code-review feedback caught the
// previous list silently naming `activity` and `liquidity_confidence_*`
// that don't exist in the real schema; the strict required-set guard
// below would abort a backup whose REQUIRED list drifts but the
// optional list could still silently skip mis-named tables. Both
// lists are now grounded against the live schema.
const ARCHIVE_TABLES_REQUIRED = [
  // Diagnostic + legal audit — irrecoverable without backup.
  'diag_errors',
  'diag_legal_holds',
  'diag_legal_hold_audit',
  // User-supplied / user-derived state (HF alert thresholds,
  // notification dedupe state, Telegram chat links). Born off chain,
  // losing them = user-visible breakage on restore.
  'user_thresholds',
  'notify_state',
  // Pre-grace warning dedupe (migration 0023, keeper-written). Same
  // born-off-chain class as notify_state — and it FK-cascades from
  // user_thresholds (ON DELETE CASCADE), so a replace-style restore
  // of the parent destroys it; without a backed-up copy it was
  // unrecoverable and users got duplicate pre-grace warnings after
  // every restore (#1480, found in #1450 r30).
  'pre_grace_notify_state',
  'telegram_links',
  // signed_offers is HYBRID (#1481): EIP-712 offers users POSTed to the
  // book, which exist nowhere on chain until filled, with a status the
  // indexer projects from chain events. Its migration (0033) is applied on
  // every database, so it is plain REQUIRED. The restore imports the user's
  // part and hands the projected part back to the block-zero replay
  // (`scripts/restore-from-archive.mjs`, RESTORE_PROJECTIONS).
  // (prepay_listing_match_breadcrumbs was the second hybrid table until
  // #2757 retired the app POST that wrote its off-chain rows; it is
  // replay-derived now and not archived.)
  'signed_offers',
];

// Rollout-aware required set: REQUIRED once its migration has been
// applied, but a Worker deploy ordered BEFORE the migration must not
// abort the whole nightly — no rows can exist in a table that isn't
// there yet, so nothing is being lost (Codex round-5 P2). Missing →
// loud warn + the daily ops message's open-ticket count reads
// "n/a (table missing)", so the gap is operator-visible either way.
//   - support_tickets (#1040 phase 1, migration 0028) — the DURABLE
//     record of user support requests (message, optional reply
//     email, consented diagnostics). Once the migration lands, a D1
//     loss without backup would silently drop every ticket.
// The migration prefix lets the export loop ask wrangler's
// `d1_migrations` bookkeeping whether the table is SUPPOSED to
// exist: "no such table" post-migration is a table loss and aborts.
const ARCHIVE_TABLES_REQUIRED_ONCE_MIGRATED: Array<{
  table: string;
  migrationPrefix: string;
}> = [
  { table: 'support_tickets', migrationPrefix: '0028' },
  //   (recycle_day_backfill, migration 0047, was archived here until #2937
  //   retired it: nothing ever wrote it, every chain is a fresh deploy with
  //   no pre-cutover recycling day to recover, and a later migration drops
  //   it — which this list must not outlive, or the nightly would read the
  //   dropped table as a post-migration table LOSS and abort. The restore
  //   converter still recognises it in older archives; see
  //   RETIRED_ARCHIVE_TABLES in scripts/restore-from-archive.mjs.)
  //   - loan_orphans (#2197, migration 0065) — `loans` rows the indexer
  //     proved the chain has no loan for, moved out of publication with the
  //     whole row kept. A block-zero replay cannot recreate one (its
  //     initiation is not in canonical history), so without the archive a
  //     D1 loss would erase the only record of what was withdrawn.
  { table: 'loan_orphans', migrationPrefix: '0065' },
  //   - failed_tx, failed_tx_cursor, failed_tx_range (#3918, migration 0123)
  //     — the failed transaction record: each error and explanation decoded
  //     while the node still held the block's state, and the pass's position
  //     and range statements. No replay recreates them. A stored explanation
  //     is bounded at 256 KB a record by the write route, and failures are
  //     few, but this is the table to watch against the archive's memory
  //     ceiling.
  { table: 'failed_tx', migrationPrefix: '0123' },
  { table: 'failed_tx_cursor', migrationPrefix: '0123' },
  { table: 'failed_tx_range', migrationPrefix: '0123' },
  //   - service_build_history (#3921, migration 0126) — which build of each
  //     service ran from when, noted as it ran. No replay recreates it.
  { table: 'service_build_history', migrationPrefix: '0126' },
  //   - service_errors, service_error_hours (#3922, migration 0131) — each
  //     failed or refused request to a service, with its reference, and the
  //     per-hour counts. Seen as the requests failed; no replay recreates
  //     them. Kept 90 days and capped per hour, so small.
  { table: 'service_errors', migrationPrefix: '0131' },
  { table: 'service_error_hours', migrationPrefix: '0131' },
  //   - signed_offer_withdrawals (#4810, migration 0161) — the orders their
  //     makers withdrew from the book. A withdrawal is final: without the
  //     record a restore would let the order's old consent list it again.
  //     Seen as the maker asked; no replay recreates it.
  { table: 'signed_offer_withdrawals', migrationPrefix: '0161' },
];

// Re-derivable tables (backed up as restore-performance optimisation only).
const ARCHIVE_TABLES_OPTIONAL = [
  'offers',
  'loans',
  'activity_events',
  'oracle_snapshot_state',
  'indexer_cursor',
  'liquidity_confidence',
];

/**
 * Tables whose rows say something about each other. Each group is read in one
 * D1 batch, which is one transaction, so an archive holds them as of one
 * moment. Read one query at a time, a write between two of them leaves an
 * archive the live database never was:
 *   - a signed order beside the record that its maker withdrew it (#4810); a
 *     withdrawal is final, and the live book never holds both;
 *   - a per-loan alert state whose wallet's settings are not there, which the
 *     restore refuses (its foreign key would fail);
 *   - a legal hold without its audit entry, which the restore refuses too;
 *   - a failed-transaction cursor past failures the archive does not have, so
 *     a restored pass would never look for them again;
 *   - a recorded service error and the count of its hour, which one write
 *     stores together.
 * A table that relates to none is read alone.
 *
 * At most FIVE tables in a group: their columns are read by one statement that
 * joins a query per table, and D1 refuses a sixth. The nightly's tests hold it.
 */
const SNAPSHOT_GROUPS: readonly (readonly string[])[] = [
  ['signed_offers', 'signed_offer_withdrawals'],
  ['user_thresholds', 'notify_state', 'pre_grace_notify_state'],
  ['diag_legal_holds', 'diag_legal_hold_audit'],
  ['failed_tx', 'failed_tx_cursor', 'failed_tx_range'],
  ['service_errors', 'service_error_hours'],
];

// #1440 — the lz-watcher D1 export was removed. `vaipakam-lz-watcher` was
// deleted on 2026-07-28 and its database holds only alert-dedup state and
// block cursors for a transport the T-068 CCIP migration retired, so there
// is nothing left worth preserving nightly. The `lzAlerts` manifest section
// is dropped with it; a restore reading an older manifest still finds the
// historical entries in that manifest, which is the correct behaviour —
// manifests describe the run that produced them.

// Hard memory ceiling. Cloudflare Workers' isolate cap is 128 MB; we
// guard at 100 MB to leave headroom for stack + transient buffers
// during encryption + upload. When a future month's growth pushes
// past this, the nightly aborts loudly via the manifest's
// `archiveBytes` and pages the operator — better than a silent
// resource-limit crash. A streaming implementation that removes this
// ceiling is tracked as a Stage A.1 follow-up; the design doc §6
// sequencing already lists it.
// The value lives in ./limits, shared with the backup watcher (#1473).

/**
 * The rows of one statement. D1 answers a statement that ran with a `results`
 * list, so an answer without one is a failed read, never an empty table.
 */
function rowsOf<T>(res: { results?: T[] } | null | undefined, what: string): T[] {
  if (!Array.isArray(res?.results)) throw new Error(`BACKUP ABORT: ${what} gave no answer`);
  return res.results;
}

/** The tables the database holds now. */
async function existingTables(db: D1Database): Promise<Set<string>> {
  const res = await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all<{ name: string }>();
  return new Set(rowsOf(res, 'the list of tables').map((r) => r.name));
}

/**
 * The migrations wrangler has recorded as applied, or null when the database
 * holds no migration list. This is what tells a table whose migration has not
 * run from one that was lost, so a list that is there and cannot be read stops
 * the nightly (#4944 r4): read as "nothing applied", it would let a lost table
 * pass as one not made yet, and the night be reported as a success.
 */
async function appliedMigrations(db: D1Database, present: ReadonlySet<string>): Promise<string[] | null> {
  if (!present.has('d1_migrations')) return null;
  try {
    const res = await db.prepare(`SELECT name FROM d1_migrations ORDER BY id`).all<{ name: string }>();
    return rowsOf(res, 'the migration list').map((r) => r.name);
  } catch (err) {
    throw new Error(`BACKUP ABORT: the migration list of vaipakam-warm could not be read: ${(err as Error).message}`);
  }
}

type SchemaRow = TableExport['schema'][number] & { tbl: string };

/**
 * Export `tables` as of one moment: every statement in one D1 batch, which
 * runs as one transaction.
 *
 * ONE statement reads the columns of the whole group, and one each its rows:
 * a statement in a batch counts against the 50 a run may make on the free
 * plan, and a schema read per table put the nightly at 51 (#4944 r7).
 */
async function exportSnapshot(db: D1Database, tables: readonly string[]): Promise<TableExport[]> {
  // One row per column — captures the schema so a restore can detect drift
  // before importing into the wrong shape.
  const columns = tables
    .map((t) => `SELECT '${t}' AS tbl, cid, name, type, "notnull", dflt_value, pk FROM pragma_table_info('${t}')`)
    .join(' UNION ALL ');
  const results = await db.batch<unknown>([db.prepare(columns), ...tables.map((t) => db.prepare(`SELECT * FROM ${t}`))]);
  const schemas = rowsOf(results[0], `the columns of ${tables.join(', ')}`) as SchemaRow[];
  return tables.map((name, i) => {
    const rows = rowsOf(results[i + 1], `the rows of ${name}`) as TableExport['rows'];
    const schema = schemas
      .filter((c) => c.tbl === name)
      .map(({ tbl: _tbl, ...column }) => column)
      .sort((x, y) => x.cid - y.cid);
    if (schema.length === 0) throw new Error(`BACKUP ABORT: ${name} has no columns: it is not there`);
    return {
      name,
      schema,
      rowCount: rows.length,
      rows,
    };
  });
}

/** The record `judge` finds the restore would refuse, named without what it
 *  holds, or null. Anything but a refusal is a fault and is thrown. */
function refusedRecord(otherwise: string, judge: () => void): string | null {
  try {
    judge();
    return null;
  } catch (err) {
    if (err instanceof RestoreError) return err.where ?? otherwise;
    throw err;
  }
}

/** The bucket's documents, and the first of them the restore would refuse. */
async function exportR2Bucket(bucket: R2Bucket): Promise<{ objects: R2Object[]; refused: string | null }> {
  const out: R2Object[] = [];
  let refused: string | null = null;
  let cursor: string | undefined = undefined;
  for (;;) {
    const list = await bucket.list({ cursor, limit: 1000 });
    for (const obj of list.objects) {
      const got = await bucket.get(obj.key);
      // Listed, then not there to read: a legal document the archive would
      // lack without a word. Nothing deletes one in normal running.
      if (!got) throw new Error(`BACKUP ABORT: legal document ${obj.key} is listed but could not be read`);
      const buf = await got.arrayBuffer();
      const bytes = new Uint8Array(buf);
      // Base64-encode for JSON embedding. R2 legal-vault holds
      // operator-uploaded documents (PDFs, scans) — sizes are
      // bounded by the legal-hold UI's per-file limit.
      let s = '';
      for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      const doc = { key: obj.key, size: bytes.length, sha256: await sha256Hex(bytes), base64Body: btoa(s) };
      refused ??= refusedRecord(`legal document ${obj.key}`, () => {
        validateR2Key(doc.key);
        judgeR2Object(doc, bytes, doc.sha256);
      });
      out.push(doc);
    }
    if (!list.truncated) break;
    if (!list.cursor) throw new Error('BACKUP ABORT: the legal document list stopped part-way');
    cursor = list.cursor;
  }
  return { objects: out, refused };
}

/** Compute a stable schema hash so a restore that sees a schema drift
 *  can fail loud and call out which table changed. Lex-sort column
 *  defs by `cid` before hashing — D1's `PRAGMA table_info` already
 *  returns in `cid` order but explicit sort guards against any future
 *  D1 behaviour change. */
async function schemaHash(
  schema: Array<{ cid: number; name: string; type: string; notnull: number; pk: number }>,
): Promise<string> {
  const normalised = [...schema]
    .sort((a, b) => a.cid - b.cid)
    .map((c) => `${c.cid}:${c.name}:${c.type}:${c.notnull}:${c.pk}`)
    .join('|');
  return sha256Hex(new TextEncoder().encode(normalised));
}

/**
 * One archive the run wrote, as the nightly report names it. Deliberately no
 * object name: the random nonce in the name is what keeps a leaked write key
 * from overwriting the archive, so it is never logged or posted (design §4).
 * The SHA-256 is enough to match the archive against the watcher's ledger.
 */
export interface WrittenArchive {
  tier: ArchiveTier;
  period: string;
  bytes: number;
  sha256: string;
}

export interface BackupRunOutput {
  archives: WrittenArchive[];
  /** The recipient set every archive of this run is encrypted to. */
  recipientSet: number;
  rowsBackedUp: number;
  r2ObjectsBackedUp: number;
  /** Open support tickets in the snapshot the archive holds, or null when the
   *  database has no such table yet. */
  openSupportTickets: number | null;
  durationMs: number;
  /**
   * The first record the restore would refuse, named without its contents, or
   * null when the archives restore as they are. The archives are written all
   * the same: they are the evidence of what the record held, and they carry
   * every other record. But the restore stops at it, so the night is no
   * success, and the operator hears of it while the database is still there to
   * correct (#4944 r5).
   */
  refusedRecord: string | null;
}

/**
 * The database half of an archive: every table it carries, and the migrations
 * that had run. Aborts on anything it could not read or could not account for,
 * except a re-derivable table, which costs the restore a shortcut and no record,
 * and on a database whose schema the restore would refuse.
 */
export async function exportArchiveDb(db: D1Database): Promise<{
  archive: TableExport[];
  migrations: string[] | null;
  /** The first row the restore would refuse, or null. */
  refused: string | null;
}> {
  const archiveTables: TableExport[] = [];
  const present = await existingTables(db);
  const migrations = await appliedMigrations(db, present);
  const wanted = [
    ...ARCHIVE_TABLES_REQUIRED,
    ...ARCHIVE_TABLES_REQUIRED_ONCE_MIGRATED.map((g) => g.table),
    ...ARCHIVE_TABLES_OPTIONAL,
  ];
  // Migration-gated tables may be absent for exactly one reason: their
  // migration has not run (checked against wrangler's d1_migrations
  // bookkeeping). A missing table on a post-migration DB is a table LOSS, and
  // a "successful" nightly silently missing the durable ticket records is the
  // failure mode this Worker exists to prevent (Codex rounds 6+7 P2). With no
  // migration list there is nothing to confirm it by, so that aborts too.
  for (const g of ARCHIVE_TABLES_REQUIRED_ONCE_MIGRATED) {
    if (present.has(g.table)) continue;
    if (migrations === null) {
      throw new Error(`BACKUP ABORT: vaipakam-warm.${g.table} is missing, and there is no migration list to say it is not due yet`);
    }
    if (migrations.some((m) => m.startsWith(`${g.migrationPrefix}_`))) {
      throw new Error(`BACKUP ABORT: vaipakam-warm.${g.table} is missing on a post-migration DB`);
    }
  }
  const taken = new Set<string>();
  for (const t of wanted) {
    if (!present.has(t)) {
      // A required table that is truly missing is caught by the guard after
      // the loop; one this deploy never had must not kill the run.
      console.warn(`[backup] skipped vaipakam-warm.${t}: no such table`);
      continue;
    }
    if (taken.has(t)) continue;
    const group = (SNAPSHOT_GROUPS.find((g) => g.includes(t)) ?? [t]).filter((x) => present.has(x));
    for (const x of group) taken.add(x);
    try {
      archiveTables.push(...(await exportSnapshot(db, group)));
    } catch (err) {
      // A re-derivable table is a restore shortcut, so failing to read one
      // costs the shortcut. Anything else is the record itself: a D1 fault,
      // permission problem or query regression aborts.
      if (group.every((x) => ARCHIVE_TABLES_OPTIONAL.includes(x))) {
        console.warn(`[backup] skipped vaipakam-warm.${group.join(', ')}: ${(err as Error).message}`);
        continue;
      }
      throw new Error(`BACKUP ABORT: export of vaipakam-warm.${group.join(', ')} failed: ${(err as Error).message}`);
    }
  }
  // Required-table guards — if a born-off-chain table truly isn't
  // there, that's the backup pipeline silently losing data, not a
  // schema migration that hasn't run yet. Page operator on either DB.
  const missingArchive = ARCHIVE_TABLES_REQUIRED.filter(
    (t) => !archiveTables.some((e) => e.name === t),
  );
  if (missingArchive.length > 0) {
    throw new Error(
      `BACKUP ABORT: required tables missing from vaipakam-warm: ${missingArchive.join(', ')}`,
    );
  }
  // Migration-gated tables missing → warn loudly but keep the run:
  // aborting here would drop the WHOLE nightly (diag/legal/alerts)
  // over a table that cannot hold data yet.
  for (const g of ARCHIVE_TABLES_REQUIRED_ONCE_MIGRATED) {
    if (!archiveTables.some((e) => e.name === g.table)) {
      console.warn(
        `[backup] migration-gated table ${g.table} missing — apply its migration; nightly continues without it`,
      );
    }
  }
  // A migration that landed during the reads may have given one table its new
  // columns and left out another it made, so the archive would be of no one
  // schema and the restore would refuse it.
  const after = await appliedMigrations(db, await existingTables(db));
  if (JSON.stringify(after) !== JSON.stringify(migrations)) {
    throw new Error('BACKUP ABORT: a migration ran during the backup; run it again');
  }
  // Judged by the restore's own rules before anything is published (#4944 r5).
  // The list above can be steady and still stop part-way through an upgrade,
  // where the tables are of no release's schema: that archive would be stored,
  // reported as a success, and refused on the day it is needed.
  const archive = archiveTables.filter((t) => {
    if (!RE_DERIVABLE_TABLES.has(t.name)) return true;
    // A shortcut the restore could not take is left out, like one that could
    // not be read; carried, it would stop the restore of everything else.
    const bad = refusedRecord(t.name, () => judgeRows(t));
    if (bad !== null) console.warn(`[backup] skipped vaipakam-warm.${t.name}: the restore would refuse ${bad}`);
    return bad === null;
  });
  let refused: string | null = null;
  try {
    const { importable, ctx } = judgeSection(archive, { migrations, warn: () => {} });
    for (const t of importable) {
      if (!RE_DERIVABLE_TABLES.has(t.name)) refused ??= refusedRecord(t.name, () => judgeRows(t, ctx));
    }
  } catch (err) {
    if (!(err instanceof RestoreError)) throw err;
    if (err.where === undefined) {
      throw new Error(
        `BACKUP ABORT: vaipakam-warm is not in a state a restore accepts, as while its migrations are only partly applied. ` +
          `Finish them and run the backup again. Nothing was written tonight; the last archive stands. ${err.message}`,
      );
    }
    refused = err.where;
  }
  return { archive, migrations, refused };
}

export async function runNightlyBackup(env: Env, b2Cfg: B2Config): Promise<BackupRunOutput> {
  const startedAt = Date.now();

  // 1. Export the database.
  const { archive: archiveTables, migrations, refused: refusedRow } = await exportArchiveDb(env.DB_ARCHIVE);
  // 2. Export the R2 legal-vault.
  const { objects: r2Objects, refused: refusedDocument } = await exportR2Bucket(env.R2_LEGAL_VAULT);
  // What only the two halves together can say.
  const legal = legalRecordRefusal({ d1: { archive: archiveTables }, r2: { objects: r2Objects } });
  const refused = refusedRow ?? refusedDocument ?? (legal && `the legal hold records (${legal.lines.length} of them)`);

  // 3+4. Serialize, then seal once per tier. The recipient set is chosen
  //    once, at the start of the run, which is also the time every header
  //    and plaintext states as `createdAt`; the watcher judges the header
  //    against the set in force then.
  //    JSON is fine at this scale (≤ 10 GB year-1); if archive size
  //    becomes a bottleneck a future PR can swap to a streaming
  //    format (NDJSON line-delimited + Reader-aware encryption).
  const createdAt = new Date(startedAt).toISOString();
  const recipientSet = recipientSetForRun(startedAt);
  const serialize = (tables: TableExport[]): Uint8Array => {
    const plaintext = new TextEncoder().encode(
      JSON.stringify({
        version: 1,
        createdAt,
        // What had run, so a restore can tell a table that was not made yet
        // from one that is missing.
        d1: { archive: tables, migrations },
        r2: { bucket: 'vaipakam-legal-vault', objects: r2Objects },
      }),
    );
    // Memory ceiling — checked BEFORE encryption, which holds the plaintext
    // and the ciphertext at once; a post-encryption check would be too late,
    // because the encrypt call itself would exhaust the isolate first. The
    // stored archive is the plaintext plus the format's bounded overhead
    // (MAX_STORED_ARCHIVE_BYTES in ./limits).
    if (plaintext.byteLength > MAX_ARCHIVE_BYTES) {
      throw new Error(
        `BACKUP ABORT: archive plaintext size ${plaintext.byteLength} bytes ` +
        `exceeds MAX_ARCHIVE_BYTES (${MAX_ARCHIVE_BYTES}). Cloudflare Workers' ` +
        `128 MB isolate cap means encryption would exhaust the Worker. Time to ship ` +
        `the streaming implementation (Stage A.1 follow-up).`,
      );
    }
    return plaintext;
  };

  // One archive: sealed to the recipients, digested, and given its manifest.
  // The manifest is small and unencrypted: metadata only (row counts, schema
  // hashes, the archive's SHA-256), no plaintext data. The backup watcher
  // compares it with the bytes it downloads.
  const seal = async (tables: TableExport[], plaintext: Uint8Array, tier: ArchiveTier, period: string) => {
    const archive = await sealArchive({ set: recipientSet, plaintext, tier, period, createdAt });
    const archiveSha = await sha256Hex(archive);
    const manifest: Manifest = {
      version: 1,
      createdAt,
      schemaVersion: 2,
      archive: {
        sha256: archiveSha,
        byteLength: archive.byteLength,
        encryption: PK_SCHEME,
        recipientSet: recipientSet.set,
      },
      d1: {
        archive: await Promise.all(
          tables.map(async (t) => ({
            table: t.name,
            rowCount: t.rowCount,
            schemaHash: await schemaHash(t.schema),
          })),
        ),
      },
      r2: {
        bucket: 'vaipakam-legal-vault',
        objectCount: r2Objects.length,
        totalBytes: r2Objects.reduce((acc, o) => acc + o.size, 0),
      },
    };
    return { archive, archiveSha, manifest };
  };

  // 5. Upload — archive first, then manifest. A failure between the two
  //    leaves an archive without a manifest, which the backup watcher waits
  //    for (MANIFEST_GRACE_MS) and then records as such. The opposite order
  //    would leave a manifest naming an archive that never landed.
  //
  // Tiered prefixes match the lifecycle rules in `bucket-lifecycle.json`:
  //   archives/<date>/<nonce>.bin          — daily.
  //   archives-monthly/<month>/<nonce>.bin — 1st of the month.
  //   archives-yearly/<year>/<nonce>.bin   — 1 January, no rule (indefinite).
  //
  // Every archive gets its OWN random 16-byte nonce (32 hex chars), shared
  // only with its manifest. The write key cannot list the bucket, and the
  // nonce is now written nowhere the Worker or Cloudflare keeps (it is not
  // logged and not in the ops message), so overwriting an archive in place
  // means guessing a 128-bit value; a write to a new name is caught by the
  // watcher as an ambiguous period (design §4).
  const dateKey = createdAt.slice(0, 10); // YYYY-MM-DD
  const monthKey = createdAt.slice(0, 7); // YYYY-MM
  const yearKey = createdAt.slice(0, 4); // YYYY
  const isFirstOfMonth = dateKey.endsWith('-01');
  const isFirstOfYear = dateKey.endsWith('-01-01');
  const written: WrittenArchive[] = [];
  const upload = async (tier: ArchiveTier, period: string, sealed: Awaited<ReturnType<typeof seal>>) => {
    const nonce = newNonce();
    // The prefixes are the tier table's, the one the watcher reads too.
    const spec = TIERS.find((t) => t.tier === tier)!;
    // Each PUT is labelled by tier and period: its errors reach the ops
    // channel and the logs, and never carry the name (see `putObject`).
    await putObject(b2Cfg, `${spec.archivePrefix}${period}/${nonce}.bin`, sealed.archive, 'application/octet-stream', {
      label: `${tier} ${period} archive`,
    });
    await putObject(
      b2Cfg,
      `${spec.manifestPrefix}${period}/${nonce}.json`,
      new TextEncoder().encode(JSON.stringify(sealed.manifest, null, 2)),
      'application/json',
      { label: `${tier} ${period} manifest` },
    );
    written.push({ tier, period, bytes: sealed.archive.byteLength, sha256: sealed.archiveSha });
  };

  // DAILY tier — the FULL table set, including support_tickets. Built,
  // uploaded, then RELEASED before any long-tier build: holding two
  // ciphertexts (plus the second build's plaintext) at once could push a
  // well-under-the-guard archive past the 128 MB isolate cap on exactly the
  // runs that build twice (Codex round-5 P2).
  {
    const plaintext = serialize(archiveTables);
    await upload('daily', dateKey, await seal(archiveTables, plaintext, 'daily', dateKey));
  }

  // LONG tiers (monthly and yearly) — ONE plaintext that EXCLUDES
  // `support_tickets`. The Privacy Policy promises tickets are deleted no
  // later than 12 months after submission; a ticket caught by a monthly cut
  // could outlive that (Codex round-5 P1) and an indefinite yearly copy would
  // keep it forever. With the exclusion, a ticket's backup copies live ONLY
  // in the daily tier.
  //
  // The plaintext is shared; the encryption is not. Each tier is sealed on
  // its own, with its own data key, IV, header and nonce, so the January
  // monthly and the yearly are unrelated ciphertexts and the watcher's
  // replay check needs no exception for them (design §5.3). They are sealed
  // and uploaded one after the other, so at most one ciphertext is held
  // beside the plaintext.
  if (isFirstOfMonth || isFirstOfYear) {
    const longTables = archiveTables.filter((t) => t.name !== 'support_tickets');
    const plaintext = serialize(longTables);
    if (isFirstOfMonth) await upload('monthly', monthKey, await seal(longTables, plaintext, 'monthly', monthKey));
    if (isFirstOfYear) await upload('yearly', yearKey, await seal(longTables, plaintext, 'yearly', yearKey));
  }

  const rowsBackedUp = archiveTables.reduce((a, t) => a + t.rowCount, 0);
  return {
    archives: written,
    recipientSet: recipientSet.set,
    rowsBackedUp,
    r2ObjectsBackedUp: r2Objects.length,
    openSupportTickets: archiveTables.find((t) => t.name === 'support_tickets')?.rows.filter((t) => t.status === 'open').length ?? null,
    durationMs: Date.now() - startedAt,
    refusedRecord: refused,
  };
}

/** A fresh 16-byte nonce as 32 hex characters. */
function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}
