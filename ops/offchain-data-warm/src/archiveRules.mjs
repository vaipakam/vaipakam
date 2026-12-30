/**
 * What makes a backup archive one that can be restored (#4944 r5).
 *
 * One statement, read by both ends: `scripts/restore-from-archive.mjs` before
 * it writes anything, and the nightly (`src/backup.ts`) before it publishes.
 * While each end had its own idea of a complete archive, a backup taken with
 * an upgrade part-way through reported success and could never be restored.
 *
 * No I/O and no Node module: the Worker bundles this file, and the restore
 * script runs it under plain Node outside the pnpm workspace.
 */

// The indexer's statement of a stored signed offer (#1481), by relative path
// for the same reason.
import { previousSignedOfferRowProblem, signedOfferRowProblem, storedOrderRelease } from '../../../packages/lib/src/signedOfferWire.mjs';
import { LOAN_ORPHAN_RELATED_TABLES, loanOrphanRelatedKeysProblem } from '../../../packages/lib/src/loanOrphanRelated.mjs';

// Canonical legal-vault key shape, generated at
// `apps/agent/src/diagLegalDoc.ts` (`legal-holds/<sha256>.pdf`).
// Anything else in an archive is a reason to stop and look — after a
// compromise, "unexpected" and "hostile" are indistinguishable.
const R2_KEY_SHAPE = /^legal-holds\/[0-9a-f]{64}\.pdf$/;

// SQL identifiers come out of the archive too, so they are untrusted
// input like everything else in it.
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

// Per-section table ALLOWLISTS. Identifier syntax alone is not
// validation: `d1_migrations` is a perfectly-shaped identifier, and a
// hostile archive naming it would otherwise get a printed
// `DELETE FROM "d1_migrations"` command against the production
// database (Codex #1484 r1). The backup only ever exports these fixed
// sets (`backup.ts` ARCHIVE_TABLES_* + the legacy lz-watcher trio), so
// anything else in an archive is wrong or hostile — either way, stop.
// Keep in sync with backup.ts; the #1481 classification guard watches
// the backup side of that sync.
export const BORN_OFF_CHAIN_TABLES = new Set([
  'diag_errors',
  'diag_legal_holds',
  'diag_legal_hold_audit',
  'user_thresholds',
  'notify_state',
  'pre_grace_notify_state', // archived since #1480; absent from older archives
  'telegram_links',
  'support_tickets',
  // #2197 (migration 0065) — loan rows proven absent on chain and withdrawn
  // from publication. A replay cannot recreate them, so the archive is the
  // only copy of the withdrawn row.
  'loan_orphans',
  // #1481 — the HYBRID table: born off chain, with columns the replay
  // maintains. Imported through RESTORE_PROJECTIONS below, which hands the
  // replay-maintained part back to the §6 replay instead of restoring it.
  'signed_offers',
  // #3918 (migration 0123) — the failed transaction record and its pass's
  // state: decoded while the node still held the state, so no replay can
  // recreate them.
  'failed_tx',
  'failed_tx_cursor',
  'failed_tx_range',
  // #3921 (migration 0126) — the build history, noted as each service ran.
  'service_build_history',
  // #3922 (migration 0131) — the service error record and its hourly counts,
  // noted as each request failed.
  'service_errors',
  'service_error_hours',
  // #4810 (migration 0161) — the orders their makers withdrew. Final, so a
  // restore must keep them or an old consent could list one again.
  'signed_offer_withdrawals',
]);
// Archived as a restore-performance optimisation ONLY. The runbook's
// default treatment for these is §6 clear-and-replay from chain — a
// batch generated from the archive is a stale cross-query snapshot,
// so these are emitted under a separate skip-by-default heading, never
// mixed into the apply sequence (Codex #1484 r5).
export const RE_DERIVABLE_TABLES = new Set([
  'offers',
  'loans',
  'activity_events',
  'oracle_snapshot_state',
  'indexer_cursor',
  'liquidity_confidence',
]);
const KNOWN_ARCHIVE_TABLES = new Set([...BORN_OFF_CHAIN_TABLES, ...RE_DERIVABLE_TABLES]);
const KNOWN_LZ_TABLES = new Set(['lz_alert_state', 'scan_cursor', 'oft_balance_history']);

/**
 * Tables the backup USED to export to d1.archive and no longer does, each
 * with why. Recognised so an archive from before the retirement stays
 * restorable — refusing it as unknown would make every archive of that era
 * unusable, including the known-good baseline an incident restore may need
 * to reach back for — but NEVER imported, and no batch (not even a clear)
 * is emitted for it: nothing reads the table, and once its drop migration
 * has applied the live schema has no table a clear could target.
 *
 * A retired table is accepted only EMPTY. Each one is listed here because
 * nothing in the platform ever produced rows for it, so an archived row is
 * not something this converter can explain. Skipping it would hide that;
 * importing it is impossible. The converter refuses instead, like any other
 * shape the writer cannot produce, and the operator picks a different
 * archive or escalates.
 */
export const RETIRED_ARCHIVE_TABLES = new Map([
  [
    'recycle_day_backfill',
    'pre-cutover recycling day figures (migration 0047, #1349 M5), retired by #2937: ' +
      'no writer ever shipped, and every chain is a fresh deploy with no pre-cutover day to recover',
  ],
]);

// FK children of user_thresholds (ON DELETE CASCADE). Replacing the
// parent destroys live child rows, so an archive that carries the
// parent but not a child cannot be applied without silent child loss.
const CASCADE_CHILDREN = ['notify_state', 'pre_grace_notify_state'];
// The FK columns those children share with the parent.
const CASCADE_FK_COLUMNS = ['wallet', 'chain_id'];

// Every era of the backup emits these unconditionally, even at zero
// rows (`backup.ts` ARCHIVE_TABLES_REQUIRED minus the era-gated
// additions). A d1.archive that lacks any of them is truncated or
// hostile — `[]` is exactly as wrong as a missing field, and the r1
// required-section guard alone accepted it (Codex #1484 r2).
const BASELINE_TABLES = [
  'diag_errors',
  'diag_legal_holds',
  'diag_legal_hold_audit',
  'user_thresholds',
  'notify_state',
  'telegram_links',
];
// Era-gated: absent from archives older than their rollout — warn.
// (pre_grace_notify_state's era gap is warned about by the cascade
// check below, with the cascade-specific consequence spelled out.)
const ERA_GATED_TABLES = {
  support_tickets: 'migration 0028 (#1040)',
  loan_orphans: 'migration 0065 (#2197)',
  // Its migration is older than the archiving: what gates it is #1481, the
  // change that started exporting it.
  signed_offers: 'the backup since #1481',
  failed_tx: 'migration 0123 (#3918)',
  failed_tx_cursor: 'migration 0123 (#3918)',
  failed_tx_range: 'migration 0123 (#3918)',
  service_build_history: 'migration 0126 (#3921)',
  service_errors: 'migration 0131 (#3922)',
  service_error_hours: 'migration 0131 (#3922)',
  signed_offer_withdrawals: 'migration 0161 (#4810)',
};
// `pre_grace_notify_state` is read only where the archive states its
// migrations; an older one is warned about with its cascade below.
const PRE_GRACE_SINCE = 'migration 0023 (#1480)';

// Live column sets for the born-off-chain tables (Codex #1484 r13):
// an archive whose schema OMITS a nullable/defaulted column — together
// with its rows — converts to perfectly valid SQL that completes and
// silently NULLs that column for every row after the replace-DELETE
// (e.g. dropping user_thresholds.tg_chat_id disables every Telegram
// alert). The archived schema must therefore CONTAIN at least these
// columns (a superset is fine: a newer-era archive with added columns
// either matches a migrated live schema or fails loudly at import).
// Source of truth: apps/indexer/migrations (CREATE TABLE + ALTERs).
// Scope: born-off-chain only — the re-derivable tables' default
// treatment is §6 clear-and-replay, and the legacy-lz section
// restores a retired ops db.
const REQUIRED_TABLE_COLUMNS = {
  user_thresholds: [
    'wallet', 'chain_id', 'warn_hf', 'alert_hf', 'critical_hf',
    'tg_chat_id', 'push_channel', 'created_at', 'updated_at',
    'locale', 'notify_maturity_approaching', 'last_test_alert_at',
    // Not `settings_issued_at` (#3836): an archive from before it restores
    // the column as NULL, which only means no settings save is ordered yet
    // for that row; the next signed save sets it.
  ],
  notify_state: ['wallet', 'chain_id', 'loan_id', 'last_band', 'last_hf_milli', 'last_sent_ts'],
  pre_grace_notify_state: ['wallet', 'chain_id', 'loan_id', 'last_sent_ts'],
  telegram_links: ['code', 'wallet', 'chain_id', 'expires_at'],
  diag_errors: [
    'id', 'recorded_at', 'client_at', 'fingerprint', 'area', 'flow', 'step',
    'error_type', 'error_name', 'error_selector', 'error_message',
    'redacted_wallet', 'chain_id', 'loan_id', 'offer_id',
    'app_locale', 'app_theme', 'viewport', 'app_version', 'wallet_hash',
  ],
  support_tickets: [
    'ticket_id', 'created_at', 'message', 'email', 'diagnostics', 'page', 'chain_id', 'status',
  ],
  diag_legal_holds: [
    'wallet_hash', 'hold_reason', 'disclosure_allowed', 'disclosure_note',
    'legal_doc_ref', 'legal_doc_sha256', 'created_at', 'updated_at',
  ],
  diag_legal_hold_audit: [
    'id', 'at', 'action', 'wallet_hash', 'admin_wallet',
    'detail', 'legal_doc_ref', 'legal_doc_sha256',
  ],
  // `row_json` and `related_json` are the withdrawn rows themselves; without
  // them the record says only that something was withdrawn, not what.
  loan_orphans: [
    'id', 'move_id', 'chain_id', 'diamond', 'loan_id', 'from_status', 'observed_block',
    'withdrawn_at', 'row_json', 'related_json', 'reviewed_at',
  ],
  // `order_json` and `signature` are what a taker submits on chain; without
  // them a restored row advertises an offer nobody can fill.
  signed_offers: [
    'chain_id', 'order_hash', 'signer', 'order_json', 'signature',
    'offer_type', 'lending_asset', 'collateral_asset', 'duration_days',
    'asset_type', 'collateral_asset_type', 'interest_rate_bps', 'interest_rate_bps_max',
    'amount', 'amount_max', 'collateral_amount', 'collateral_amount_max',
    'fill_mode', 'expires_at', 'deadline', 'nonce',
    'status', 'filled_amount', 'created_at', 'updated_at', 'offer_set',
    // #4810 (migration 0161): when the order joins the public book. Its
    // default (0, public from the start) would publish an order held for a
    // named wallet or a list, so an archive must carry it, and the row check
    // compares it with the order.
    'public_from',
    // #4810 (migration 0161): the maker's consent to publish a reserved
    // order. Kept with the order it publishes.
    'publication_signature',
    // Migration 0165: the shortest term the order can be taken at. NULL reads
    // as an order in an older shape, which the book leaves out.
    'min_term_days',
  ],
  // The decoded error and explanation are the point of the record; without
  // them a restored row says only that something failed.
  failed_tx: [
    'chain_id', 'tx_hash', 'block_hash', 'block_number', 'block_time', 'tx_index', 'diamond',
    'sender', 'contract', 'function_selector', 'function_name', 'loan_id', 'offer_id',
    'error_selector', 'error_name', 'error_values', 'found_by', 'mode', 'source', 'explanation',
    'explanation_cut', 'unavailable', 'gas_used', 'gas_limit', 'used_all_gas', 'not_reproduced',
    'state_unreachable', 'replaced_at', 'recorded_at',
  ],
  failed_tx_cursor: ['chain_id', 'diamond', 'mode', 'block_number', 'block_time', 'watched_share_bps', 'slow_block_number', 'list_from_block', 'audit_day', 'audit_from', 'audit_to', 'updated_at'],
  failed_tx_range: [
    'chain_id', 'kind', 'from_block', 'to_block', 'block_hash', 'reason', 'found', 'missed',
    'marked', 'replaced_at', 'recorded_at',
  ],
  service_build_history: ['service', 'seen_at', 'build', 'version_id', 'source'],
  // The reference is what an operator searches by; without it a restored row
  // cannot be tied to what the user saw.
  service_errors: ['id', 'service', 'method', 'route', 'status', 'reference', 'reference_source', 'build', 'version_id', 'at'],
  service_error_hours: ['service', 'hour_start', 'failures'],
  // The withdrawal time is what the status read reports; the key is what
  // refuses the order again.
  signed_offer_withdrawals: ['chain_id', 'order_hash', 'withdrawn_at'],
};

// The primary key of every table the backup exports, in key order, with the
// type the migrations declare for each column (`archiveKeys.test.mjs` compares
// both with the migrated database). The key never comes from the archive's own
// `pk` ordinals, which whoever wrote the archive also wrote (Codex #1484 r15);
// only the retired lz-watcher's tables fall back to them.
//
// The type matters because rows are compared here as JSON and by the database
// after it has converted them: the text '84532' and the number 84532 are two
// keys here and one there. So a key is accepted only in its declared type.
const PRIMARY_KEYS = {
  user_thresholds: { wallet: 'TEXT', chain_id: 'INTEGER' },
  notify_state: { wallet: 'TEXT', chain_id: 'INTEGER', loan_id: 'INTEGER' },
  pre_grace_notify_state: { wallet: 'TEXT', chain_id: 'INTEGER', loan_id: 'INTEGER' },
  telegram_links: { code: 'TEXT' },
  diag_errors: { id: 'TEXT' },
  support_tickets: { ticket_id: 'TEXT' },
  diag_legal_holds: { wallet_hash: 'TEXT' },
  diag_legal_hold_audit: { id: 'INTEGER' },
  loan_orphans: { id: 'INTEGER' },
  signed_offers: { chain_id: 'INTEGER', order_hash: 'TEXT' },
  failed_tx: { chain_id: 'INTEGER', tx_hash: 'TEXT', block_hash: 'TEXT' },
  failed_tx_cursor: { chain_id: 'INTEGER' },
  failed_tx_range: { chain_id: 'INTEGER', kind: 'TEXT', from_block: 'INTEGER', to_block: 'INTEGER' },
  service_build_history: { service: 'TEXT', seen_at: 'INTEGER', build: 'TEXT' },
  service_errors: { id: 'INTEGER' },
  service_error_hours: { service: 'TEXT', hour_start: 'INTEGER' },
  signed_offer_withdrawals: { chain_id: 'INTEGER', order_hash: 'TEXT' },
  offers: { chain_id: 'INTEGER', offer_id: 'INTEGER' },
  loans: { chain_id: 'INTEGER', loan_id: 'INTEGER' },
  activity_events: { chain_id: 'INTEGER', block_number: 'INTEGER', log_index: 'INTEGER' },
  oracle_snapshot_state: { chain_id: 'INTEGER' },
  indexer_cursor: { chain_id: 'INTEGER', kind: 'TEXT' },
  liquidity_confidence: { chain_id: 'INTEGER', asset: 'TEXT' },
};
export const primaryKeyTypes = (table) => (Object.hasOwn(PRIMARY_KEYS, table) ? PRIMARY_KEYS[table] : undefined);
const KEY_TYPE_HOLDS = {
  INTEGER: (v) => Number.isSafeInteger(v) && v >= 0,
  TEXT: (v) => typeof v === 'string' && v.isWellFormed(),
};

// Every OTHER uniqueness the schema declares on a born-off-chain table,
// from the same migrations (#2636 r5). A duplicate fails its constraint
// mid-batch exactly as a duplicate primary key does, so each set below is
// checked the same way. Today only migration 0065 declares one.
const TRUSTED_UNIQUE_KEYS = {
  loan_orphans: [['move_id']],
};

// Per-column shapes the writer guarantees, checked before any SQL is
// emitted (#2636 r5). `loan_orphans.move_id` is `crypto.randomUUID()`
// (src/loanOrphans.ts), and the operator's review command quotes it, so a
// value of any other shape is refused rather than restored.
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The signed-offer route (apps/indexer/src/signedOfferRoutes.ts) stores the
// struct hash and the signer lowercased. The signature columns are judged with
// the order they belong to (`signedOfferRowProblem`), by the route's own rule.
const HASH_SHAPE = /^0x[0-9a-f]{64}$/;
const ADDRESS_SHAPE = /^0x[0-9a-f]{40}$/;
const TRUSTED_COLUMN_SHAPES = {
  loan_orphans: { move_id: UUID_SHAPE },
  signed_offers: { order_hash: HASH_SHAPE, signer: ADDRESS_SHAPE },
  // The withdrawal route (apps/indexer/src/signedOfferPublicationRoutes.ts)
  // stores the order hash lowercased, as the book does.
  signed_offer_withdrawals: { order_hash: HASH_SHAPE },
  // The write route (apps/indexer/src/failedTx.ts) stores these lowercased
  // and in these shapes, and refuses any other.
  failed_tx: { tx_hash: HASH_SHAPE, block_hash: HASH_SHAPE, diamond: ADDRESS_SHAPE, sender: ADDRESS_SHAPE, contract: ADDRESS_SHAPE },
  failed_tx_cursor: { diamond: ADDRESS_SHAPE },
  // Written only through @vaipakam/lib/buildHistory, which stores the deploy
  // stamp's tag or 'unstamped' and nothing else.
  service_build_history: { build: /^(?:[0-9a-f]{12}(?:-dirty)?|unstamped)$/ },
  // Written only through @vaipakam/lib/serviceErrors: a Crockford reference,
  // a route pattern (the service's own route words and placeholders, never
  // an address; a word is lower case, may start with a digit, `1inch`, but
  // is never all digits or hex-shaped) and the
  // deploy stamp's tag or 'unstamped'.
  service_errors: {
    reference: /^[0-9A-HJKMNP-TV-Z]{10}$/,
    route: /^\/(?:(?:(?!(?:0x)?[0-9a-f]+(?:\/|$))(?![0-9]+(?:\/|$))[a-z0-9][a-z0-9_-]{0,31}|:n|:hex|:x|:more)(?:\/|$))*$/,
    build: /^(?:[0-9a-f]{12}(?:-dirty)?|unstamped)$/,
  },
};

/**
 * How each HYBRID table is restored (#1481): the part a user created off
 * chain is imported, and the part the indexer projects from chain events is
 * handed back to the §6 block-zero replay, which runs after §4's import and
 * rebuilds it from canonical history. Restoring that part from the archive
 * instead would keep whatever the archive says, including a value written by
 * whoever tampered with the database before the backup ran, wherever no
 * later chain event happens to overwrite it.
 *
 * Each entry maps one archived row to the row to import, with the projected
 * columns reset to the value the replay starts from. `check-table-classification.mjs`
 * requires an entry here for every table it classifies `hybrid`, and none
 * for any other table.
 *
 *   - `signed_offers`: the signed order (struct, signature, promoted market
 *     columns, timestamps) is the user's; `status` and `filled_amount` are
 *     the lifecycle projection of SignedOfferFilled / SignedOfferMatched /
 *     SignedOfferCancelled / SignedOfferNonceBurned. Every one of those
 *     handlers updates only an `active` row and writes the cumulative fill
 *     read from chain at the event's block, so a row imported as
 *     `active` / `0` comes out of the replay in its true state.
 */
export const RESTORE_PROJECTIONS = {
  // #3921 B2 — the row's last-event columns are part of the projection too:
  // the replay names the event that next changes it.
  signed_offers: (row) => ({
    ...row,
    status: 'active',
    filled_amount: '0',
    // Migration 0166: the block time of the event that ended it, which the
    // replay writes again with the status.
    ended_at: null,
    last_event_block: null,
    last_event_tx_index: null,
    last_event_log_index: null,
  }),
};

// Whole-row checks the writer's own invariants allow, run before any SQL is
// emitted (#2636 r6). A `loan_orphans` entry is only worth restoring if its
// payloads can put the withdrawal back: `row_json` is the `loans` row as it
// stood, so it must be that loan's row with the status the entry says it was
// withdrawn from, and `related_json` holds exactly the related tables the move
// writes (`packages/lib/src/loanOrphanRelated.mjs`, shared with it), each row about the same loan and carrying the rowid
// the move deleted. Returns a problem string, or null.
function loanOrphanRowProblem(row) {
  let loan;
  let related;
  try {
    loan = JSON.parse(row.row_json);
    related = JSON.parse(row.related_json);
  } catch {
    return 'row_json or related_json is not JSON';
  }
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!isObject(loan)) return 'row_json is not an object';
  if (loan.chain_id !== row.chain_id || loan.loan_id !== row.loan_id) {
    return 'row_json describes a different chain or loan than the entry';
  }
  if (loan.status !== row.from_status) return 'row_json status differs from from_status';
  if (!isObject(related)) return 'related_json is not an object';
  const keysProblem = loanOrphanRelatedKeysProblem(Object.keys(related));
  if (keysProblem) return keysProblem;
  for (const t of LOAN_ORPHAN_RELATED_TABLES.filter((x) => Object.hasOwn(related, x))) {
    if (!Array.isArray(related[t])) return `related_json.${t} is not an array`;
    for (const r of related[t]) {
      if (!isObject(r) || !Number.isInteger(r.orphan_rowid)) return `related_json.${t} has a row without its orphan_rowid`;
      if (r.chain_id !== row.chain_id || r.loan_id !== row.loan_id) {
        return `related_json.${t} has a row about a different chain or loan`;
      }
    }
  }
  return null;
}
const TRUSTED_ROW_CHECKS = {
  loan_orphans: loanOrphanRowProblem,
  // #1481 — the stored order must be one a taker can replay and the book can
  // read: `order_json` the canonical serialization of a well-formed order,
  // every market column the field it copies, a signature of a shape the route
  // stores (a contract account's may be any length, `0x` included), and the
  // maker's consent to list exactly where the order needs it. The rule is the indexer POST
  // route's own (`packages/lib/src/signedOfferWire.mjs`), so an archived row
  // is re-admitted only in the form the route would have written. Whether the
  // signature is the signer's is #2899.
  signed_offers: signedOfferRowProblem,
};

/**
 * Archived rows a restore leaves out on purpose, each counted under its reason
 * and printed: a row that is real and that nobody could use. Asked before the
 * row's own checks, which would refuse the archive over it. Returns the reason,
 * or null for a row to import. `ctx` holds what the archive's other tables say.
 *
 *   - `signed_offers`, withdrawn (#4810): the maker withdrew the order, and a
 *     withdrawal is final. The live book never holds both (one batch records
 *     the withdrawal and drops the order), so an archive with both was read
 *     while the withdrawal landed: the withdrawal is the later fact. Imported,
 *     the order would be back in the book as live.
 *   - `signed_offers`, an earlier release's order: see
 *     `previousSignedOfferRowProblem`. It never fills and the book hides it.
 *     In a backup from before this release's upgrade every order is one
 *     (`isPreUpgradeOrders`), whichever earlier format it is in.
 */
const EARLIER_FORMAT = 'signed in an earlier release’s order format, which the contract no longer accepts';
const SET_ASIDE = {
  signed_offers: (row, ctx) => {
    if (ctx.preUpgradeOrders || previousSignedOfferRowProblem(row) === null) return EARLIER_FORMAT;
    if (signedOfferRowProblem(row) === null && ctx.withdrawnOrders.has(orderKey(row))) return 'withdrawn by its maker';
    return null;
  },
};
const orderKey = (row) => JSON.stringify([row.chain_id, row.order_hash]);

/** The columns the withdrawal release's migrations gave `signed_offers`. */
const UPGRADE_ORDER_COLUMNS = ['public_from', 'publication_signature', 'min_term_days'];
const UPGRADE_MIGRATION = '0161';

/**
 * Whether `signed_offers` was archived before the withdrawal release's upgrade (#4944
 * r4): a real backup, and the only one there is if the database is lost
 * between the upgrade and the first backup after it. Its orders were all
 * signed in an earlier format, so each is set aside, and the rest of the
 * archive is restored as usual.
 *
 * Decided by what such an archive must be, never by the missing withdrawal
 * table alone, which a truncated archive lacks too:
 *   - the withdrawal table and all three columns are absent. Some but not
 *     others is no release's schema, and goes on to the checks that refuse it;
 *   - the archive does not say migration 0161 ran. A backup since then
 *     states its applied migrations; one from before never did;
 *   - no order is in a format signed since. One would mean the schema was cut
 *     down after the upgrade, and that its withdrawals are unknown.
 */
function isPreUpgradeOrders(tables, migrations) {
  const orders = tables.find((t) => t.name === 'signed_offers');
  if (!orders || !Array.isArray(orders.schema) || tables.some((t) => t.name === 'signed_offer_withdrawals')) return false;
  if (orders.schema.some((c) => UPGRADE_ORDER_COLUMNS.includes(c?.name))) return false;
  if (migrations !== undefined && (migrations === null || migrationRan(migrations, UPGRADE_MIGRATION))) {
    fail(
      'archive carries signed_offers without the columns and the withdrawal table of migration 0161, ' +
        'and does not show that migration as still to run — truncated or hostile archive, refusing',
    );
  }
  for (const [i, row] of (Array.isArray(orders.rows) ? orders.rows : []).entries()) {
    if (storedOrderRelease(row?.order_json) !== null) {
      failRow(
        `signed_offers row ${i}`,
        `table signed_offers row ${i}: an order signed after that upgrade, in an archive without signed_offer_withdrawals ` +
          'and the columns added with it — which orders their makers withdrew is unknown; truncated or hostile archive, refusing',
      );
    }
  }
  return true;
}

const MIGRATION_NAME = /^\d{4}_[A-Za-z0-9_]+\.sql$/;
const migrationRan = (migrations, prefix) => migrations.some((m) => m.startsWith(`${prefix}_`));

/** Refuse a stated migration list that is not one: names, each once. `null`
 *  when the backup found no migration list, `undefined` for an archive from
 *  before backups stated them. */
function judgeMigrations(m) {
  if (m === undefined || m === null) return;
  if (
    !Array.isArray(m) || m.length === 0 || new Set(m).size !== m.length ||
    !m.every((x) => typeof x === 'string' && MIGRATION_NAME.test(x))
  ) {
    fail('d1.migrations is not a list of migration names — refusing');
  }
}

// A column the platform's own database has. SQLite takes `Public_From` and
// `public_from` for one column, and every rule here compares names exactly, so
// a name is accepted only as the migrations write it.
const COLUMN_NAME = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * What must hold of one table before any rule may look a column or a key up in
 * it: its columns are named as the database names them, each once, and every
 * row's key is in the key's own type. Asked first of every table, by both ends
 * and by the conversion itself. Returns the column names.
 */
function judgeTable(table) {
  const name = assertIdentifier(table?.name, 'table');
  if (!Array.isArray(table.schema) || table.schema.length === 0) {
    fail(`table ${name}: archive carries no schema — cannot order columns`);
  }
  const columns = table.schema.map((c) => assertIdentifier(c?.name, `table ${name} column`));
  if (new Set(columns.map((c) => c.toLowerCase())).size !== columns.length) {
    fail(`table ${name}: archived schema names a column more than once (${columns.join(', ')}) — refusing`);
  }
  if (!Array.isArray(table.rows)) fail(`table ${name}: rows is not an array`);
  const key = primaryKeyTypes(name);
  if (key === undefined) return columns;
  const misnamed = columns.filter((c) => !COLUMN_NAME.test(c));
  if (misnamed.length > 0) {
    fail(`table ${name}: archived schema has column(s) ${misnamed.join(', ')}, which the database names otherwise — refusing`);
  }
  const missing = Object.keys(key).filter((c) => !columns.includes(c));
  if (missing.length > 0) {
    fail(`table ${name}: archived schema lacks primary-key column(s) ${missing.join(', ')} — cannot verify key uniqueness`);
  }
  for (const [i, row] of table.rows.entries()) {
    if (row === null || typeof row !== 'object') failRow(`${name} row ${i}`, `table ${name} row ${i}: not a row — refusing`);
    for (const [column, type] of Object.entries(key)) {
      if (!KEY_TYPE_HOLDS[type](row[column])) {
        failRow(`${name} row ${i}`, `table ${name} row ${i}: key column ${column} is not ${type === 'TEXT' ? 'text' : 'a whole number'}, as the database stores it — refusing to restore it`);
      }
    }
  }
  return columns;
}

/** What one table's rows are judged against from the archive's others. */
function archiveContext(tables, preUpgradeOrders = false) {
  const withdrawals = tables.find((t) => t.name === 'signed_offer_withdrawals');
  return { preUpgradeOrders, withdrawnOrders: new Set((Array.isArray(withdrawals?.rows) ? withdrawals.rows : []).map(orderKey)) };
}

// The archived legal-hold tables whose rows carry `legal_doc_ref`
// (the R2 bucket key — `diagErasure.ts`: "the bucket key becomes the
// hold's legal_doc_ref").
const LEGAL_REF_TABLES = ['diag_legal_holds', 'diag_legal_hold_audit'];

// The writer's per-column shapes for those tables (Codex #1484 r11):
// `wallet_hash` is always HMAC-SHA256 hex (`diagHash.ts` — 64
// lowercase hex chars); `admin_wallet` is the lowercased
// signature-recovered admin address. Anything else can be restored
// into the TEXT columns without SQLite complaint, but production
// lookups recompute the canonical values and would never find the
// row — a hold under a malformed hash blocks nothing, and a gutted
// admin_wallet erases attribution from the append-only record.
const WALLET_HASH_SHAPE = /^[0-9a-f]{64}$/;
const ADMIN_WALLET_SHAPE = /^0x[0-9a-f]{40}$/;
/** The writer's `set-disclosure` audit detail (`diagErasure.ts`):
 *  `disclosure_allowed=<0|1>; note=<note>`, with a NULL note written as ''. */
const DISCLOSURE_DETAIL_SHAPE = /^disclosure_allowed=([01]); note=(.*)$/s;
/** A writer timestamp or autoincrement id: `unixepoch()` / SQLite rowid,
 *  so a positive safe integer and nothing else. */
const isPositiveInt = (v) => Number.isSafeInteger(v) && v > 0;

// The ingestion path's byte invariants (`diagLegalDoc.ts`): non-empty,
// capped, starting with the PDF magic. The key SHAPE guarantees none
// of this — a correctly content-addressed key can sit over arbitrary
// bytes, and restoring those as `application/pdf` re-launders content
// production would have refused (Codex #1484 r3). Mirror the gate.
const MAX_LEGAL_DOC_BYTES = 15 * 1024 * 1024;
const PDF_MAGIC = new TextEncoder().encode('%PDF-');

/**
 * A refusal. `where` is set when one record is at fault rather than the shape
 * of the whole archive, and names it by table and row, or by document, without
 * its contents: the message may quote a wallet or a stored value, and the
 * nightly's report goes to a chat.
 */
export class RestoreError extends Error {
  constructor(message, where) {
    super(message);
    this.where = where;
  }
}

export function fail(message) {
  throw new RestoreError(message);
}
function failRow(where, message) {
  throw new RestoreError(message, where);
}


export function assertIdentifier(name, ctx) {
  if (typeof name !== 'string' || !IDENTIFIER.test(name)) {
    fail(`${ctx}: identifier ${JSON.stringify(name)} is not a bare SQL identifier — refusing`);
  }
  return name;
}

/** SQLite literal for one archived value. Strict on purpose: the D1
 *  export produces only strings, finite numbers, and nulls; anything
 *  else means the archive is not what this script was written for,
 *  and guessing a representation would silently corrupt the restore.
 *  Every string is accepted: SQL text ends at a NUL character, so a string
 *  holding one is written as its bytes and read back as the same text. */
const needsBytes = (s) => s.includes('\u0000');
const hexOf = (s) => Array.from(utf8.encode(s), (b) => b.toString(16).padStart(2, '0')).join('');
export function sqlLiteral(value, ctx) {
  if (value === null) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(`${ctx}: non-finite number ${value}`);
    return String(value);
  }
  if (typeof value === 'string') {
    if (needsBytes(value)) return `CAST(X'${hexOf(value)}' AS TEXT)`;
    return `'${value.replaceAll("'", "''")}'`;
  }
  fail(`${ctx}: unrecognised value type ${typeof value} (${JSON.stringify(value)}) — refusing`);
}

/** Convert one TableExport into a replace-not-merge SQL batch. */
export function tableToSql(table) {
  return tableToBatch(table).sql;
}

/** The batch for one TableExport, with how many archived rows it imports
 *  (`imported`, the figure the post-import COUNT(*) must equal). Every
 *  archived row is validated before a hybrid table's projection (see
 *  RESTORE_PROJECTIONS) resets the part the §6 replay rebuilds. `setAside`
 *  counts the rows left out on purpose, by reason (see SET_ASIDE). */
export function tableToBatch(table, ctx = archiveContext([])) {
  const tally = { imported: 0, setAside: {} };
  const lines = [...tableStatements(table, ctx, tally)];
  return { sql: lines.join('\n') + '\n', ...tally };
}

/**
 * The lines of that batch, one at a time, so the nightly can ask whether every
 * row restores without holding a second copy of the table. `tally` receives
 * the counts.
 */
export function* tableStatements(table, ctx = archiveContext([]), tally = { imported: 0, setAside: {} }) {
  const columns = judgeTable(table);
  const { name, rows } = table;
  if (typeof table.rowCount === 'number' && table.rowCount !== rows.length) {
    fail(
      `table ${name}: archive header says rowCount=${table.rowCount} but carries ${rows.length} rows — archive is self-inconsistent`,
    );
  }
  yield* [
    `-- ${name}.sql — generated by restore-from-archive.mjs (#1477).`,
    `-- Replace-not-merge: the leading DELETE makes the import safe for`,
    `-- selective restores into a live database (OffChainRestore.md §4).`,
    `DELETE FROM "${name}";`,
  ];
  const colList = columns.map((c) => `"${c}"`).join(', ');
  // Duplicate primary keys cannot come out of a SELECT — only a
  // tampered archive carries them — and emitting them anyway produces
  // a batch that fails its UNIQUE constraint MID-file at D1, leaving
  // the table partially restored after its DELETE already committed
  // (Codex #1484 r12). For known tables the key columns come from the
  // PRIMARY_KEYS map, never the archive's own `pk` ordinals — an
  // attacker who duplicates a key can also clear the ordinals and
  // empty the check (r15). Unknown tables fall back to the ordinals.
  const trustedKey = primaryKeyTypes(name);
  const pkCols = trustedKey ? Object.keys(trustedKey) : table.schema
    .filter((c) => typeof c.pk === 'number' && c.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((c) => c.name);
  const uniqueSets = [...(pkCols.length > 0 ? [pkCols] : []), ...(TRUSTED_UNIQUE_KEYS[name] ?? [])];
  for (const cols of uniqueSets) {
    if (cols.some((c) => !columns.includes(c))) {
      fail(`table ${name}: archived schema lacks unique column(s) ${cols.filter((c) => !columns.includes(c)).join(', ')} — cannot verify uniqueness`);
    }
  }
  const seenKeys = uniqueSets.map(() => new Set());
  const shapes = TRUSTED_COLUMN_SHAPES[name] ?? {};
  const { setAside } = tally;
  for (const [i, row] of rows.entries()) {
    try {
      yield* rowLines(i, row);
    } catch (e) {
      // Every refusal below is about this one row.
      if (e instanceof RestoreError) e.where = `${name} row ${i}`;
      throw e;
    }
  }
  function* rowLines(i, row) {
    const keys = Object.keys(row);
    // Strict shape check: a row keyed differently from the schema is
    // drift INSIDE one archive, which the export cannot produce.
    if (keys.length !== columns.length || keys.some((k) => !columns.includes(k))) {
      fail(`table ${name} row ${i}: row keys [${keys}] do not match schema columns [${columns}]`);
    }
    for (const [k, cols] of uniqueSets.entries()) {
      const key = JSON.stringify(cols.map((c) => row[c]));
      if (seenKeys[k].has(key)) {
        fail(
          `table ${name} row ${i}: duplicate ${cols === pkCols ? 'primary key' : 'unique key'} (${cols.join(', ')}) = ${key} — ` +
            `a SELECT cannot produce duplicate keys, so the archive was tampered with; ` +
            `importing would fail the UNIQUE constraint mid-batch and leave a partial restore`,
        );
      }
      seenKeys[k].add(key);
    }
    // First: a row left out is never written, so no writer's shape applies to
    // it, and one that fails a shape must not stop the whole restore.
    const aside = Object.hasOwn(SET_ASIDE, name) ? SET_ASIDE[name](row, ctx) : null;
    if (aside !== null) {
      setAside[aside] = (setAside[aside] ?? 0) + 1;
      return;
    }
    for (const [col, shape] of Object.entries(shapes)) {
      if (typeof row[col] !== 'string' || !shape.test(row[col])) {
        fail(`table ${name} row ${i}: column ${col} is not the shape the writer produces — refusing to restore it`);
      }
    }
    const problem = TRUSTED_ROW_CHECKS[name]?.(row);
    if (problem) fail(`table ${name} row ${i}: ${problem} — refusing to restore it`);
    const projection = Object.hasOwn(RESTORE_PROJECTIONS, name) ? RESTORE_PROJECTIONS[name] : null;
    const restored = projection ? projection(row) : row;
    yield* rowStatements(name, columns, colList, pkCols, restored, `table ${name} row ${i}`);
    tally.imported++;
  }
}

/**
 * D1 refuses a statement over 100,000 bytes, a single large value included
 * (Cloudflare's import guide, "statement too long"). A row that would not fit
 * one INSERT is imported in pieces: the INSERT carries its longest text values
 * empty, and each piece of them is appended by an UPDATE keyed on the row's
 * primary key, so every statement fits and the value arrives whole
 * (#3918: a stored explanation may be up to 256 KB). Pieces are cut on code
 * points, never inside a character. A row without a primary key cannot be
 * addressed by an UPDATE, so one that does not fit is refused.
 */
export const D1_STATEMENT_LIMIT = 100_000;
const STATEMENT_BUDGET = 90_000;
const PIECE_BUDGET = 60_000;
const utf8 = new TextEncoder();
const bytes = (s) => utf8.encode(s).byteLength;

function splitPieces(value) {
  // As bytes, every byte takes two characters; quoted, only a quote does.
  const inBytes = needsBytes(value);
  const pieces = [];
  let piece = '';
  let size = 0;
  for (const ch of value) {
    const w = bytes(ch) * (inBytes || ch === "'" ? 2 : 1);
    if (size + w > PIECE_BUDGET && piece) {
      pieces.push(piece);
      piece = '';
      size = 0;
    }
    piece += ch;
    size += w;
  }
  pieces.push(piece);
  return pieces;
}

export function rowStatements(name, columns, colList, pkCols, row, ctx) {
  const literal = (c, v) => sqlLiteral(v, `${ctx} column ${c}`);
  const insertOf = (r) => `INSERT INTO "${name}" (${colList}) VALUES (${columns.map((c) => literal(c, r[c])).join(', ')});`;
  const whole = insertOf(row);
  if (bytes(whole) <= STATEMENT_BUDGET) return [whole];
  if (pkCols.length === 0) fail(`${ctx}: row is over D1's statement limit and the table has no primary key to rebuild it by`);
  // The longest text values leave the INSERT, one at a time, until it fits:
  // a row can be over the limit by one long value or by several shorter ones.
  const first = { ...row };
  const appends = [];
  const byLength = columns
    .filter((c) => typeof row[c] === 'string' && !pkCols.includes(c))
    .map((c) => [c, bytes(literal(c, row[c]))])
    .sort((a, b) => b[1] - a[1]);
  for (const [c] of byLength) {
    if (bytes(insertOf(first)) <= STATEMENT_BUDGET) break;
    first[c] = '';
    for (const piece of splitPieces(row[c])) appends.push([c, piece]);
  }
  const where = pkCols.map((c) => `"${c}" = ${literal(c, row[c])}`).join(' AND ');
  const out = [
    insertOf(first),
    ...appends.map(([c, piece]) => `UPDATE "${name}" SET "${c}" = "${c}" || ${literal(c, piece)} WHERE ${where};`),
  ];
  for (const st of out) {
    if (bytes(st) > D1_STATEMENT_LIMIT) fail(`${ctx}: a statement is still over D1's ${D1_STATEMENT_LIMIT}-byte limit after splitting`);
  }
  return out;
}

/** Everything this converter knows — allowlists, required sections,
 *  row semantics — is specific to archive version 1. A future format
 *  whose arrays happen to resemble v1 must stop HERE, not be silently
 *  interpreted under obsolete assumptions (Codex #1484 r3). */
export function assertVersion(archive) {
  if (archive?.version !== 1) {
    fail(
      `archive version is ${JSON.stringify(archive?.version)} — this converter understands ` +
        `exactly version 1; a newer archive needs a newer converter`,
    );
  }
}

/**
 * The section's tables minus the retired ones, each retired table checked
 * empty and announced. A retired table carrying rows is refused: nothing
 * ever wrote it, so the rows are unexplained, and nothing would ever read
 * them if they were put back.
 */
function dropRetiredTables(tables, warn) {
  const kept = [];
  for (const table of tables) {
    const why = RETIRED_ARCHIVE_TABLES.get(table?.name);
    if (why === undefined) {
      kept.push(table);
      continue;
    }
    const rows = table.rows;
    if (!Array.isArray(rows) || rows.length > 0 || (table.rowCount ?? 0) !== 0) {
      fail(
        `archive carries rows (or a non-zero rowCount) for retired table ${table.name} — ` +
          `${why}. Nothing ever wrote it, so this is not a shape the backup produces; ` +
          `pick a different archive, or escalate: this can be evidence of pre-backup tampering`,
      );
    }
    warn(
      `ℹ archive carries retired table ${table.name} (empty) — skipped: no batch is ` +
        `emitted and nothing is imported (${why}).`,
    );
  }
  return kept;
}

/** Containment first (traversal is fatal wherever shape validation
 *  might later loosen), then the canonical shape. */
export function validateR2Key(key) {
  if (typeof key !== 'string' || key.length === 0) fail(`r2: empty/non-string key`);
  if (key.includes('\\') || key.includes('\u0000')) {
    fail(`r2 key ${JSON.stringify(key)}: backslash/NUL — refusing`);
  }
  if (key.split('/').some((seg) => seg === '..' || seg === '')) {
    fail(`r2 key ${JSON.stringify(key)}: absolute or dot-dot segment — filesystem traversal, refusing`);
  }
  if (!R2_KEY_SHAPE.test(key)) {
    fail(
      `r2 key ${JSON.stringify(key)}: does not match the canonical legal-vault shape ` +
        `legal-holds/<64-hex>.pdf — stop and inspect the archive (OffChainRestore.md §5)`,
    );
  }
  return key;
}

/** Whether one archived legal document is what its key says it is. `digest` is
 *  the SHA-256 of `bytes`; the caller computes it, each with its own tools. */
export function judgeR2Object(obj, bytes, digest) {
  if (digest !== obj.sha256) {
    fail(`r2 key ${obj.key}: SHA-256 mismatch (archive says ${obj.sha256}, decoded ${digest})`);
  }
  // The vault is CONTENT-ADDRESSED: the key's 64-hex component IS
  // the document's SHA-256 (`diagLegalDoc.ts`). `obj.sha256` only
  // proves the archive is internally consistent — the backup
  // computed it over whatever bytes were in the bucket, so an
  // attacker who replaced the object pre-backup gets a matching
  // digest for free. The key hash is the independent anchor the
  // D1 `legal_doc_ref` provenance relies on (Codex #1484 r1).
  const keyHash = obj.key.slice('legal-holds/'.length, -'.pdf'.length);
  if (digest !== keyHash) {
    fail(
      `r2 key ${obj.key}: decoded bytes hash to ${digest}, but the vault is ` +
        `content-addressed and the key says ${keyHash} — the archived bytes are NOT ` +
        `the document this key was minted for; treat as tampering, not as a glitch`,
    );
  }
  // Same byte gate the ingestion path enforces — a content-addressed
  // key over non-PDF bytes means the vault held something production
  // would have refused to store.
  if (bytes.length === 0 || bytes.length > MAX_LEGAL_DOC_BYTES) {
    fail(`r2 key ${obj.key}: ${bytes.length} bytes — outside the vault's (0, ${MAX_LEGAL_DOC_BYTES}] ingestion bounds (diagLegalDoc.ts)`);
  }
  if (!PDF_MAGIC.every((b, i) => bytes[i] === b)) {
    fail(
      `r2 key ${obj.key}: bytes do not start with the PDF magic — the ingestion path ` +
        `would have refused this document, so its presence in the vault/archive is ` +
        `itself suspect (diagLegalDoc.ts)`,
    );
  }
}

/** Every non-null `legal_doc_ref` in the archived legal-hold tables
 *  must resolve to an archived R2 object. The backup exports D1 and R2
 *  independently, so an object deleted before the nightly leaves an
 *  internally consistent archive whose holds reference a document
 *  that no longer exists ANYWHERE — a restore that reports success
 *  over that is the unrecoverable-legal-document failure this whole
 *  pipeline exists to prevent (Codex #1484 r2). Returns the missing
 *  refs (with their table) for the caller to fail on. */
export function invalidLegalDocRefs(archive) {
  const r2Keys = new Set((archive?.r2?.objects ?? []).map((o) => o.key));
  const invalid = [];
  for (const table of archive?.d1?.archive ?? []) {
    if (!LEGAL_REF_TABLES.includes(table?.name)) continue;
    for (const row of table.rows ?? []) {
      const ref = row.legal_doc_ref;
      // Action-domain FIRST, independent of document presence: a
      // corrupted/hostile audit row with an unknown action and a
      // perfectly valid document pair is still an impossible record —
      // the production parser admits exactly three strings
      // (Codex #1484 r8, extending r7's documentless-only check).
      if (
        table.name === 'diag_legal_hold_audit' &&
        row.action !== 'place' &&
        row.action !== 'lift' &&
        row.action !== 'set-disclosure'
      ) {
        invalid.push({
          table: table.name,
          ref,
          problem: `audit action ${JSON.stringify(row.action)} outside the production domain ('place'/'lift'/'set-disclosure')`,
        });
        continue;
      }
      if (ref === null || ref === undefined) {
        // A HASH without a ref is never a writer-produced shape
        // (Codex #1484 r4). And null/null is table-SPECIFIC
        // (Codex #1484 r6): placing a hold REQUIRES the document
        // (`diagErasure.ts` rejects `place` without one), so a
        // current-hold row — or a `place` audit row — with neither
        // field recreates an erasure-blocking hold with no
        // authorizing evidence. The doc-less allowance is an exact-
        // string domain (`lift` / `set-disclosure`) — a relabelled
        // action (`PLACE`, `delete`, null) must not fall through it
        // (Codex #1484 r7): the production parser admits only the
        // three exact strings, so anything else is a corrupted or
        // hostile audit record.
        if (row.legal_doc_sha256 !== null && row.legal_doc_sha256 !== undefined) {
          invalid.push({ table: table.name, ref, problem: 'recorded sha present but ref is null' });
        } else if (table.name === 'diag_legal_holds') {
          invalid.push({
            table: table.name,
            ref,
            problem: 'current hold with no authorizing document (place requires one)',
          });
        } else if (table.name === 'diag_legal_hold_audit' && row.action === 'place') {
          // Domain already enforced above, so doc-less here means
          // exactly one invalid shape: a placement without evidence.
          invalid.push({
            table: table.name,
            ref,
            problem: "audit row for a 'place' with no authorizing document",
          });
        }
        continue;
      }
      // The full PAIR must hold, not just key membership (Codex #1484
      // r3): an empty ref, an off-shape ref, and a recorded sha that
      // disagrees with the hash embedded in its own key are all
      // pre-backup D1 tampering shapes that key-membership alone
      // waves through.
      if (typeof ref !== 'string' || !R2_KEY_SHAPE.test(ref)) {
        invalid.push({ table: table.name, ref, problem: 'ref is not a canonical vault key' });
        continue;
      }
      if (!r2Keys.has(ref)) {
        invalid.push({ table: table.name, ref, problem: 'document absent from the archive' });
        continue;
      }
      const keyHash = ref.slice('legal-holds/'.length, -'.pdf'.length);
      const recorded = row.legal_doc_sha256;
      // The production writer stores ref and sha TOGETHER
      // (`diagErasure.ts` derives docRef/docSha in one step), so a
      // present ref with a NULL sha is as much a tampering shape as a
      // mismatched one — the r3 null exemption was wrong (Codex #1484
      // r4).
      if (recorded === null || recorded === undefined) {
        invalid.push({ table: table.name, ref, problem: 'ref present but recorded sha is null' });
      } else if (recorded !== keyHash) {
        invalid.push({
          table: table.name,
          ref,
          problem: `recorded sha ${recorded} disagrees with the key's own hash`,
        });
      }
    }
  }
  return invalid;
}

/** Per-row writer invariants for the legal-hold tables (Codex #1484
 *  r11) — one pass that pins EVERY column shape the production writer
 *  guarantees, so this class of finding is closed as a whole rather
 *  than column-by-column:
 *
 *  - `wallet_hash` (both tables): canonical 64-lowercase-hex HMAC.
 *    SQLite would accept '' or any text, but production lookups
 *    recompute the real hash and never find the row — a hold restored
 *    under a malformed hash blocks nothing.
 *  - `admin_wallet` (audit): lowercased signature-recovered EVM
 *    address. A gutted value erases WHO took the legal action from
 *    the append-only defensible record.
 *  - `disclosure_allowed` (holds): exactly 0 or 1 — NOT NULL in the
 *    schema, and the writer binds only those two values. NULL must
 *    not be normalized into a comparable 0.
 *  - `hold_reason` (holds) and every `place` audit `detail`: a
 *    non-empty string — the parser rejects placements without one,
 *    and a gutted HISTORICAL placement erases the recorded legal
 *    basis even when the latest placement looks fine.
 *  - every `set-disclosure` audit `detail`, superseded ones included
 *    (#1489): the writer's structured format. The replay checks only
 *    the surviving latest one, so a gutted historical disclosure
 *    decision would otherwise restore silently.
 *  - timestamps and ids (#1489): `created_at` / `updated_at` (holds)
 *    and `id` / `at` (audit) are positive integers, since the writer
 *    binds `unixepoch()` and the id is an autoincrement rowid; a hold's
 *    `created_at` is not after its `updated_at`; audit ids are unique;
 *    and `at` never decreases in id order. The last one matters beyond
 *    shape: the replay orders by (at, id), and the id is the writer's
 *    own insertion sequence, so a tampered `at` could otherwise reorder
 *    the replay. Actions are human-paced, minutes apart, so a decrease
 *    is tampering rather than clock jitter; fix the data, never relax
 *    the check.
 *
 *  Returns {table, row, problem} entries for the caller to fail on. */
export function invalidLegalRowShapes(archive) {
  const invalid = [];
  for (const table of archive?.d1?.archive ?? []) {
    if (!LEGAL_REF_TABLES.includes(table?.name)) continue;
    for (const [i, row] of (table.rows ?? []).entries()) {
      const push = (problem) => invalid.push({ table: table.name, row: i, problem });
      if (typeof row.wallet_hash !== 'string' || !WALLET_HASH_SHAPE.test(row.wallet_hash)) {
        push(`wallet_hash ${JSON.stringify(row.wallet_hash)} is not the canonical 64-lowercase-hex HMAC — production would never find this row, so a hold under it blocks nothing`);
      }
      if (table.name === 'diag_legal_holds') {
        if (row.disclosure_allowed !== 0 && row.disclosure_allowed !== 1) {
          push(`disclosure_allowed ${JSON.stringify(row.disclosure_allowed)} is not exactly 0 or 1 — the column is NOT NULL and the writer binds only those values`);
        }
        if (typeof row.hold_reason !== 'string' || row.hold_reason === '') {
          push(`hold_reason ${JSON.stringify(row.hold_reason)} is not a non-empty string — the parser rejects placements without a reason`);
        }
        const timesOk = isPositiveInt(row.created_at) && isPositiveInt(row.updated_at);
        if (!timesOk) {
          push(`created_at ${JSON.stringify(row.created_at)} / updated_at ${JSON.stringify(row.updated_at)} are not both positive integers — the writer binds unixepoch() to each`);
        } else if (row.created_at > row.updated_at) {
          push(`created_at ${row.created_at} is after updated_at ${row.updated_at} — the writer only ever moves updated_at forward from created_at`);
        }
      } else {
        if (!isPositiveInt(row.id)) {
          push(`id ${JSON.stringify(row.id)} is not a positive integer — the column is an autoincrement rowid, and it orders the audit replay`);
        }
        if (!isPositiveInt(row.at)) {
          push(`at ${JSON.stringify(row.at)} is not a positive integer — the writer binds unixepoch(), and it orders the audit replay`);
        }
        if (row.action === 'set-disclosure' && (typeof row.detail !== 'string' || !DISCLOSURE_DETAIL_SHAPE.test(row.detail))) {
          push(`'set-disclosure' audit detail ${JSON.stringify(row.detail)} does not match the writer's structured format — a gutted disclosure decision erases it from the append-only record, superseded or not`);
        }
        if (typeof row.admin_wallet !== 'string' || !ADMIN_WALLET_SHAPE.test(row.admin_wallet)) {
          push(`admin_wallet ${JSON.stringify(row.admin_wallet)} is not a lowercased EVM address — the writer records the signature-recovered admin, so attribution was erased or forged`);
        }
        if (row.action === 'place' && (typeof row.detail !== 'string' || row.detail === '')) {
          push(`'place' audit detail ${JSON.stringify(row.detail)} is not the non-empty holdReason — a gutted placement erases the recorded legal basis from the append-only record`);
        }
      }
    }
    if (table.name === 'diag_legal_hold_audit') {
      // Ordering across rows: unique ids, and `at` non-decreasing in id
      // order. Rows whose id/at failed the shape check above are left to
      // that diagnostic.
      const seen = new Map(); // id -> first row index
      const ordered = [];
      for (const [i, row] of (table.rows ?? []).entries()) {
        if (!isPositiveInt(row.id)) continue;
        if (seen.has(row.id)) {
          invalid.push({ table: table.name, row: i, problem: `id ${row.id} repeats row ${seen.get(row.id)} — autoincrement ids are unique` });
          continue;
        }
        seen.set(row.id, i);
        if (isPositiveInt(row.at)) ordered.push({ i, id: row.id, at: row.at });
      }
      ordered.sort((a, b) => a.id - b.id);
      for (let k = 1; k < ordered.length; k++) {
        const prev = ordered[k - 1];
        const cur = ordered[k];
        if (cur.at < prev.at) {
          invalid.push({
            table: table.name,
            row: cur.i,
            problem: `at ${cur.at} (id ${cur.id}) is earlier than at ${prev.at} (id ${prev.id}) — the writer appends in id order with the server clock, so the replay order was tampered with`,
          });
        }
      }
    }
  }
  return invalid;
}

/** The holds table and its audit trail are exported by SEPARATE
 *  queries, so a `place`/`lift` landing between them yields an archive
 *  where every row is individually valid but the PAIR is not: a
 *  `place` audit with no current hold restores WITHOUT a legally
 *  required erasure block; a hold whose latest audit is `lift`
 *  resurrects a lifted hold and wrongly blocks erasure (Codex #1484
 *  r7). The audit trail is replayed per wallet as the writer's own
 *  STATE MACHINE (`diagErasure.ts`), ordered by (at, id) — the table
 *  is append-only autoincrement:
 *
 *  - `place` on an absent wallet inserts a fresh row: reason + doc
 *    from the request, disclosure_allowed=0 / note NULL. A re-place
 *    refreshes reason + doc and leaves disclosure UNTOUCHED. The
 *    place audit's `detail` is the raw holdReason — the same value
 *    bound into `hold_reason` (Codex #1484 r9 P2: a re-place between
 *    the two exports must not leave the register citing a stale
 *    order, so the reason is reconciled too).
 *  - `lift` DELETEs the row — reason, doc and disclosure state all
 *    die with it.
 *  - `set-disclosure` requires an existing hold (the endpoint 404s
 *    WITHOUT appending an audit row otherwise), then updates
 *    flag+note; detail format `disclosure_allowed=<0|1>; note=<note>`.
 *    A `set-disclosure` while no hold existed is therefore an
 *    impossible record and is flagged outright rather than merely
 *    ignored (Codex #1484 r9 P1 — r8's after-the-last-lift filter
 *    let one masquerade as the expected state).
 *
 *  The replayed end state (membership, document, reason, disclosure
 *  flag/note) is compared against the archived hold row; any
 *  disagreement means the two tables are not from one consistent
 *  moment (snapshot race) or were tampered with. Off-format
 *  set-disclosure detail fails rather than guesses (Codex #1484 r8).
 *  Returns {walletHash, problem} entries for the caller to fail on. */
export function reconcileLegalHolds(archive) {
  const tables = archive?.d1?.archive ?? [];
  const holds = tables.find((t) => t?.name === 'diag_legal_holds');
  const audit = tables.find((t) => t?.name === 'diag_legal_hold_audit');
  if (!holds || !audit) return []; // baseline check already fails these
  const holdByWallet = new Map(holds.rows.map((r) => [r.wallet_hash, r]));
  const byWallet = new Map(); // wallet_hash -> its audit rows
  for (const row of audit.rows) {
    // Unknown actions are already fatal via invalidLegalDocRefs.
    if (row.action !== 'place' && row.action !== 'lift' && row.action !== 'set-disclosure') continue;
    let rows = byWallet.get(row.wallet_hash);
    if (!rows) byWallet.set(row.wallet_hash, (rows = []));
    rows.push(row);
  }
  const problems = [];
  const seenWallets = new Set();
  for (const [wallet, rows] of byWallet) {
    rows.sort((a, b) => a.at - b.at || a.id - b.id);
    let held = false;
    let sawMembership = false;
    let lastPlace = null; // latest place — carries current reason + doc
    let discRow = null; // latest set-disclosure on the CURRENT row
    for (const row of rows) {
      if (row.action === 'place') {
        if (!held) discRow = null; // fresh row starts gagged (0/NULL)
        held = true;
        sawMembership = true;
        lastPlace = row;
      } else if (row.action === 'lift') {
        held = false;
        sawMembership = true;
        discRow = null; // died with the deleted row
      } else if (!held) {
        problems.push({
          walletHash: wallet,
          problem: "audit has a 'set-disclosure' while no hold existed — the production endpoint 404s without appending, so this record is impossible (tampering)",
        });
      } else {
        discRow = row;
      }
    }
    const hold = holdByWallet.get(wallet);
    if (sawMembership) seenWallets.add(wallet);
    if (!sawMembership) {
      // Only set-disclosure rows — the orphan-hold sweep below decides.
    } else if (held && !hold) {
      problems.push({
        walletHash: wallet,
        problem: "latest audit is 'place' but no current hold exists — restoring omits a legally required erasure block (snapshot race or tampering)",
      });
    } else if (!held && hold) {
      problems.push({
        walletHash: wallet,
        problem: "latest audit is 'lift' but a current hold row exists — restoring resurrects a lifted hold (snapshot race or tampering)",
      });
    } else if (held && hold) {
      if (hold.legal_doc_ref !== lastPlace.legal_doc_ref) {
        problems.push({
          walletHash: wallet,
          problem: "current hold's document differs from its latest 'place' audit — the pair is not from one consistent moment",
        });
      }
      // The production parser REJECTS a placement without a non-empty
      // string reason (`diagErasure.ts`), so an empty/NULL placement
      // detail is an impossible record — do not normalize it into a
      // comparable '' that a matching gutted hold_reason would pass
      // (Codex #1484 r10).
      if (typeof lastPlace.detail !== 'string' || lastPlace.detail === '') {
        problems.push({
          walletHash: wallet,
          problem: "latest 'place' audit carries an empty or non-string reason — the production parser requires a non-empty holdReason, so this record is impossible (tampering)",
        });
      } else if (hold.hold_reason !== lastPlace.detail) {
        problems.push({
          walletHash: wallet,
          problem: "current hold's reason differs from its latest 'place' audit — restoring would leave the legal register citing a stale order or case (snapshot race or tampering)",
        });
      }
      let expectedAllowed = 0;
      let expectedNote = '';
      if (discRow) {
        const m = DISCLOSURE_DETAIL_SHAPE.exec(String(discRow.detail ?? ''));
        if (!m) {
          problems.push({
            walletHash: wallet,
            problem: `latest 'set-disclosure' audit detail ${JSON.stringify(discRow.detail)} does not match the writer's structured format — cannot verify the hold's disclosure state`,
          });
          continue;
        }
        expectedAllowed = Number(m[1]);
        expectedNote = m[2];
      }
      // Strict on the flag: NULL/undefined must not coerce into a
      // matching 0 (invalidLegalRowShapes rejects the row anyway —
      // r11). The note's `?? ''` stays: NULL note is a legitimate
      // writer value and the audit detail encodes it as ''.
      if (hold.disclosure_allowed !== expectedAllowed || (hold.disclosure_note ?? '') !== expectedNote) {
        problems.push({
          walletHash: wallet,
          problem: "current hold's disclosure flag/note disagrees with the audit replay — restoring could surface (or gag) a retained-by-law note the latest 'set-disclosure' decided otherwise (snapshot race or tampering)",
        });
      }
    }
  }
  for (const wallet of holdByWallet.keys()) {
    if (!seenWallets.has(wallet)) {
      problems.push({
        walletHash: wallet,
        problem: 'current hold has no place/lift audit history at all — the writer always appends one',
      });
    }
  }
  return problems;
}

/** What is wrong with the archived legal holds, their audit trail and their
 *  documents taken together, or null. The lines name the records. */
export function legalRecordRefusal(archive) {
  // Per-row writer invariants on the legal tables first — a malformed
  // wallet_hash / admin_wallet / disclosure flag is restorable SQL but
  // production-impossible data (r11).
  const badShapes = invalidLegalRowShapes(archive);
  if (badShapes.length > 0) {
    return {
      lines: badShapes.map(({ table, row, problem }) => `${table} row ${row}: ${problem}`),
      message:
        `${badShapes.length} legal-hold row(s) violate the production writer's column invariants — ` +
        `the archive carries values the writer cannot produce. Pick a different archive, or ` +
        `escalate: this can be evidence of pre-backup tampering in D1`,
    };
  }
  // Cross-halves check: legal holds must not reference documents the
  // archive does not carry.
  const badDocs = invalidLegalDocRefs(archive);
  if (badDocs.length > 0) {
    return {
      lines: badDocs.map(({ table, ref, problem }) => `${table} ref ${JSON.stringify(ref)}: ${problem}`),
      message:
        `${badDocs.length} legal-hold row(s) fail the document-reference invariants — ` +
        `restoring would produce holds whose authorizing documents are missing, mislabelled ` +
        `or mismatched. Pick a different archive, or escalate: this can be evidence of ` +
        `pre-backup tampering in D1 or the vault`,
    };
  }
  const holdDrift = reconcileLegalHolds(archive);
  if (holdDrift.length > 0) {
    return {
      lines: holdDrift.map(({ walletHash, problem }) => `legal-hold reconciliation, wallet ${walletHash}: ${problem}`),
      message:
        `${holdDrift.length} wallet(s) fail hold↔audit reconciliation — the two tables were ` +
        `snapshotted at different moments (or tampered with). A hold that should not exist, ` +
        `or should, is a legal outcome, not a data glitch: pick an adjacent nightly whose ` +
        `pair reconciles, or resolve the drift manually before importing`,
    };
  }
  return null;
}

/**
 * Whether one section of an archive, as a whole, is one the restore imports:
 * the right tables, each once, in the shape of one schema, with every table
 * the others depend on. `main` is the platform's own database; the other is
 * the retired lz-watcher's.
 *
 * The backup asks this before it publishes and the restore before it writes,
 * so an archive the restore would refuse is refused while the database it
 * came from is still there (#4944 r5).
 *
 * @returns the tables to import, what their rows are judged against
 *  (`tableStatements`), and the tables this archive predates, whose live rows
 *  must be cleared.
 */
export function judgeSection(tables, { main = true, migrations, warn = (m) => console.warn(m) } = {}) {
  const allowed = main ? KNOWN_ARCHIVE_TABLES : KNOWN_LZ_TABLES;
  // Era-gated tables the archive omits: they still need an explicit clear
  // (see the warning site below) or a selective restore leaves live rows
  // the archive cannot vouch for.
  const eraLossClears = [];
  const nameList = tables.map((t) => t?.name);
  const names = new Set(nameList);
  for (const t of names) {
    const retired = main && RETIRED_ARCHIVE_TABLES.has(t);
    if (!allowed.has(t) && !retired) {
      fail(
        `archive names table ${JSON.stringify(t)} which the backup never exports to this ` +
          `section — wrong or hostile archive; refusing to emit a destructive batch for it`,
      );
    }
  }
  // The backup emits every table exactly once. Duplicates would
  // silently collapse (last-writer-wins on the output file while the
  // printed commands advertise stale row counts) — reject instead
  // (Codex #1484 r2).
  if (names.size !== nameList.length) {
    const dupes = nameList.filter((n, i) => nameList.indexOf(n) !== i);
    fail(`archive repeats table entr${dupes.length > 1 ? 'ies' : 'y'} ${[...new Set(dupes)].join(', ')} — the backup emits each table exactly once; refusing`);
  }
  // Retired tables leave the section here, before any schema, cascade or
  // batch handling: recognised, accepted only empty, never imported (see
  // RETIRED_ARCHIVE_TABLES). Everything below works on what remains.
  const importable = main ? dropRetiredTables(tables, warn) : tables;
  // Before anything is looked up in them.
  judgeMigrations(migrations);
  for (const t of importable) judgeTable(t);
  const preUpgradeOrders = main && isPreUpgradeOrders(importable, migrations);
  // Baseline completeness for the main section: every era of the
  // backup carries these even at zero rows, so `[]` or a partial
  // set is a truncated/hostile archive, not a small one.
  if (main) {
    // An archive that states its migrations, or that it found none to state,
    // settles whether a gap is the era's; an older one says nothing.
    const refuseLost = (t, since) => {
      if (migrations === undefined) return;
      const number = /^migration (\d{4})/.exec(since)?.[1];
      if (migrations !== null && number !== undefined && !migrationRan(migrations, number)) return;
      fail(`archive lacks ${t} and does not show ${since} as still to come — truncated or hostile archive, refusing`);
    };
    const missingBaseline = BASELINE_TABLES.filter((t) => !names.has(t));
    if (missingBaseline.length > 0) {
      fail(
        `archive is missing baseline table(s) ${missingBaseline.join(', ')} — the backup ` +
          `emits these unconditionally in every era, so this archive is truncated or hostile`,
      );
    }
    for (const [t, since] of Object.entries(ERA_GATED_TABLES)) {
      if (!names.has(t)) {
        // The long tiers leave support_tickets out by design.
        if (t !== 'support_tickets') refuseLost(t, since);
        if (t === 'signed_offer_withdrawals') {
          // Never cleared: a withdrawal is final (#4810), and without its
          // record the order's old consent could list it again. Keeping one
          // nobody can vouch for costs its maker a new signature at most.
          warn(
            `⚠ archive lacks ${t} (added ${since}): expected only from before it. Nothing is written to that table, ` +
              `so withdrawals the database holds now stay in force.`,
          );
          continue;
        }
        warn(`⚠ archive lacks ${t} (added ${since}) — an archive from before that is expected; anything newer is suspicious.`);
        // A warning alone leaves LIVE ROWS UNTOUCHED (Codex #1513 r3 P2).
        // The converter emits no replace batch for a table the archive
        // omits, so a selective restore into a post-migration database
        // silently preserves whatever is already there — which may be
        // exactly the fabricated state the restore exists to remove, and
        // which the read route then serves as authoritative history.
        //
        // Emit an explicit clear, so following the runbook cannot leave
        // unaccounted rows behind. Legitimately-pre-era archives lose
        // nothing (there was nothing to restore); a truncated archive
        // loses the attacker's rows, which is the point.
        eraLossClears.push(t);
      }
    }
    if (!names.has('pre_grace_notify_state')) refuseLost('pre_grace_notify_state', PRE_GRACE_SINCE);
    // Schema completeness per table: rows are validated against the
    // archive's OWN schema, so a schema that omits a live column
    // (with its rows shortened to match) converts cleanly and
    // silently NULLs that column for every restored row (Codex
    // #1484 r13).
    for (const table of importable) {
      const required = REQUIRED_TABLE_COLUMNS[table.name];
      if (!required) continue; // re-derivable: §6 clear-and-replay is the default
      const archivedCols = new Set((table.schema ?? []).map((c) => c?.name));
      const missing = required.filter(
        (c) => !archivedCols.has(c) && !(preUpgradeOrders && table.name === 'signed_offers' && UPGRADE_ORDER_COLUMNS.includes(c)),
      );
      if (missing.length > 0) {
        fail(
          `table ${table.name}: archived schema omits live column(s) ${missing.join(', ')} — ` +
            `a replace-import would silently NULL them for every row (truncated or hostile ` +
            `archive; or a migration changed the live schema — update REQUIRED_TABLE_COLUMNS)`,
        );
      }
    }
  }
  // A signed-offer table the column check above accepted carries
  // `public_from`, which migration 0161 added together with the withdrawal
  // table. So such an archive always has both; without the withdrawals,
  // every withdrawn order in it would come back as live, and the era clear
  // would drop the live record that refuses them.
  // The one archive with orders and no withdrawal table is a backup from
  // before that migration, whose orders are all set aside.
  if (names.has('signed_offers') && !names.has('signed_offer_withdrawals') && !preUpgradeOrders) {
    fail(
      'archive carries signed_offers but not signed_offer_withdrawals: the backup writes both ' +
        '(migration 0161), so which orders their makers withdrew is unknown — truncated or hostile archive, refusing',
    );
  }
  // Cascade completeness: the parent's replace-DELETE destroys live
  // child rows, so a parent without its archived children cannot be
  // applied safely (Codex #1484 r1). pre_grace_notify_state is
  // warn-not-fail: archives written before #1480 legitimately lack
  // it, and the runbook records that loss as accepted.
  if (names.has('user_thresholds')) {
    for (const child of CASCADE_CHILDREN) {
      if (names.has(child)) continue;
      if (child === 'pre_grace_notify_state') {
        warn(
          `⚠ archive carries user_thresholds but not ${child} (pre-#1480 archive?): ` +
            `the parent's replace-DELETE will cascade-erase live ${child} rows with ` +
            `nothing to re-import — accepted loss per OffChainRestore.md §4, but know it.`,
        );
      } else {
        fail(
          `archive carries user_thresholds but not ${child}: applying the parent batch ` +
            `cascade-erases live ${child} rows with nothing to re-import — dependency-` +
            `incomplete archive, refusing`,
        );
      }
    }
    // Name presence is not dependency CONSISTENCY: the backup
    // exported these tables in separate queries until #4944, so a pair
    // inserted between those queries can leave a child key with no
    // parent row in the same archive. Importing that batch commits
    // the parent (cascade-erasing live children) and then fails the
    // child's FK constraint — a partially-restored database. Check
    // the archived relation itself before emitting anything
    // (Codex #1484 r2).
    const parent = importable.find((t) => t.name === 'user_thresholds');
    const parentKeys = new Set(
      parent.rows.map((r) => JSON.stringify(CASCADE_FK_COLUMNS.map((c) => r[c]))),
    );
    for (const child of CASCADE_CHILDREN) {
      const childTable = importable.find((t) => t.name === child);
      if (!childTable) continue;
      for (const [i, row] of childTable.rows.entries()) {
        const key = JSON.stringify(CASCADE_FK_COLUMNS.map((c) => row[c]));
        if (!parentKeys.has(key)) {
          failRow(
            `${child} row ${i}`,
            `${child} row ${i} references (${CASCADE_FK_COLUMNS.map((c) => `${c}=${row[c]}`).join(', ')}) ` +
              `which is absent from the archived user_thresholds — the archive's own FK ` +
              `relation is inconsistent (snapshot race or tampering); importing it would ` +
              `commit the parent and then fail the child mid-restore, refusing`,
          );
        }
      }
    }
  }
  return { importable, ctx: archiveContext(importable, preUpgradeOrders), eraLossClears };
}

/** Whether every row of a table is one the restore writes. Throws on the first
 *  that is not; the statements themselves are discarded. */
export function judgeRows(table, ctx) {
  for (const _ of tableStatements(table, ctx));
}
