/**
 * node:test suite for restore-from-archive.mjs (#1477).
 *
 * The fixture archive deliberately carries the hostile shapes the
 * runbook's requirements name: values with embedded single quotes,
 * NULLs, keys with `../` segments, keys with shell metacharacters,
 * SHA mismatches, unknown value types, malformed identifiers — each
 * must be either handled exactly or fatal, never guessed at.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync, closeSync, existsSync, fstatSync, mkdtempSync,
  openSync, readFileSync, statSync, symlinkSync,
} from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { NO_COLLECTION, NO_RATE_LINK, NO_PRICE_LIMIT, NO_TAKER_LIST, SIGNED_OFFER_ADDED_FIELDS, canonicalOrderJson, signedOfferColumns } from '../../../packages/lib/src/signedOfferWire.mjs';
import { createHash } from 'node:crypto';
import { MIGRATIONS, asD1, insert, migrated } from './test-helpers/indexer-schema.mjs';
import path from 'node:path';

import {
  RestoreError,
  applyOrder,
  convertD1,
  materializeR2,
  invalidLegalDocRefs,
  invalidLegalRowShapes,
  reconcileLegalHolds,
  shQuote,
  sqlLiteral,
  tableToBatch,
  tableToSql,
  uploadR2,
  validateR2Key,
} from './restore-from-archive.mjs';

const HEX64 = 'a'.repeat(64);

function tableFixture(name, columns, rows, pks = {}) {
  return {
    name,
    schema: columns.map((c, i) => ({ cid: i, name: c, type: 'TEXT', notnull: 0, pk: pks[c] ?? 0 })),
    rowCount: rows.length,
    rows,
  };
}

/** Content-addressed fixture: the vault key IS the byte hash, so a
 *  valid object's key is derived from its content (as diagLegalDoc.ts
 *  mints them). Pass an explicit key only to model a hostile one. */
function r2Fixture(bytes, key) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  return {
    key: key ?? `legal-holds/${digest}.pdf`,
    size: bytes.length,
    sha256: digest,
    base64Body: Buffer.from(bytes).toString('base64'),
  };
}

function outDir() {
  return mkdtempSync(path.join(tmpdir(), 'restore-test-'));
}

/** The live column sets (apps/indexer/migrations) — convertD1 rejects
 *  an archived schema that omits any of these (r13), so the baseline
 *  fixture must mirror reality. */
const LIVE_COLUMNS = {
  user_thresholds: [
    'wallet', 'chain_id', 'warn_hf', 'alert_hf', 'critical_hf',
    'tg_chat_id', 'push_channel', 'created_at', 'updated_at',
    'locale', 'notify_maturity_approaching', 'last_test_alert_at',
  ],
  notify_state: ['wallet', 'chain_id', 'loan_id', 'last_band', 'last_hf_milli', 'last_sent_ts'],
  telegram_links: ['code', 'wallet', 'chain_id', 'expires_at'],
  diag_errors: [
    'id', 'recorded_at', 'client_at', 'fingerprint', 'area', 'flow', 'step',
    'error_type', 'error_name', 'error_selector', 'error_message',
    'redacted_wallet', 'chain_id', 'loan_id', 'offer_id',
    'app_locale', 'app_theme', 'viewport', 'app_version', 'wallet_hash',
  ],
  diag_legal_holds: [
    'wallet_hash', 'hold_reason', 'disclosure_allowed', 'disclosure_note',
    'legal_doc_ref', 'legal_doc_sha256', 'created_at', 'updated_at',
  ],
  diag_legal_hold_audit: [
    'id', 'at', 'action', 'wallet_hash', 'admin_wallet',
    'detail', 'legal_doc_ref', 'legal_doc_sha256',
  ],
};

/** A full-schema user_thresholds row; FK tests override the key. */
function utRow(overrides = {}) {
  return {
    wallet: '0xa', chain_id: 8453, warn_hf: 1.5, alert_hf: 1.2, critical_hf: 1.05,
    tg_chat_id: null, push_channel: null, created_at: 1, updated_at: 1,
    locale: 'en', notify_maturity_approaching: 1, last_test_alert_at: 0,
    ...overrides,
  };
}

/** A minimal but BASELINE-COMPLETE d1.archive — every table the backup
 *  emits unconditionally, with live-complete schemas and FK-consistent
 *  rows. Tests override / extend from here; a smaller archive is
 *  (correctly) rejected. */
function baselineArchive() {
  return [
    tableFixture('diag_errors', LIVE_COLUMNS.diag_errors, []),
    tableFixture('diag_legal_holds', LIVE_COLUMNS.diag_legal_holds, []),
    tableFixture('diag_legal_hold_audit', LIVE_COLUMNS.diag_legal_hold_audit, []),
    tableFixture('user_thresholds', LIVE_COLUMNS.user_thresholds, [utRow()]),
    tableFixture(
      'notify_state', LIVE_COLUMNS.notify_state,
      [{ wallet: '0xa', chain_id: 8453, loan_id: 1, last_band: 'healthy', last_hf_milli: 0, last_sent_ts: 0 }],
    ),
    tableFixture('telegram_links', LIVE_COLUMNS.telegram_links, []),
  ];
}

// ── sqlLiteral ────────────────────────────────────────────────────────

test('quotes strings by doubling single quotes', () => {
  assert.equal(sqlLiteral("O'Brien's $var `cmd`", 't'), "'O''Brien''s $var `cmd`'");
});

test('emits NULL, bare finite numbers; rejects the rest', () => {
  assert.equal(sqlLiteral(null, 't'), 'NULL');
  assert.equal(sqlLiteral(42.5, 't'), '42.5');
  assert.throws(() => sqlLiteral(Infinity, 't'), RestoreError);
  assert.throws(() => sqlLiteral(true, 't'), RestoreError);
  assert.throws(() => sqlLiteral({ a: 1 }, 't'), RestoreError);
  assert.throws(() => sqlLiteral(undefined, 't'), RestoreError);
});

// ── tableToSql ────────────────────────────────────────────────────────

test('batch begins with DELETE FROM and inserts every row', () => {
  const sql = tableToSql(
    tableFixture('user_thresholds', ['wallet', 'chain_id', 'note'], [
      { wallet: '0xabc', chain_id: 8453, note: "it's fine" },
      { wallet: '0xdef', chain_id: 84532, note: null },
    ]),
  );
  const statements = sql.split('\n').filter((l) => l && !l.startsWith('--'));
  assert.equal(statements[0], 'DELETE FROM "user_thresholds";');
  assert.equal(statements.length, 3);
  assert.match(statements[1], /VALUES \('0xabc', 8453, 'it''s fine'\);$/);
  assert.match(statements[2], /VALUES \('0xdef', 84532, NULL\);$/);
});

test('rejects hostile identifiers and self-inconsistent archives', () => {
  const bad = (t) => assert.throws(() => tableToSql(t), RestoreError);
  bad(tableFixture('users; DROP TABLE loans', ['a'], []));
  bad(tableFixture('users', ['a"b'], []));
  // header/rows disagreement = archive is lying about itself
  const t = tableFixture('users', ['a'], [{ a: 1 }]);
  t.rowCount = 2;
  bad(t);
  // row keyed off-schema = drift inside one archive
  bad(tableFixture('users', ['a'], [{ b: 1 }]));
});

// ── ordering ──────────────────────────────────────────────────────────

test('parents come first regardless of archive order', () => {
  const order = applyOrder([
    tableFixture('notify_state', ['a'], []),
    tableFixture('pre_grace_notify_state', ['a'], []),
    tableFixture('user_thresholds', ['a'], []),
  ]).map((t) => t.name);
  assert.deepEqual(order, ['user_thresholds', 'notify_state', 'pre_grace_notify_state']);
});

test('convertD1 writes files in apply order and routes lzAlerts separately', () => {
  const dir = outDir();
  const entries = convertD1(
    {
      version: 1,
      d1: {
        archive: baselineArchive(),
        lzAlerts: [tableFixture('lz_alert_state', ['a'], [{ a: 3 }])],
      },
    },
    dir,
    { lzDatabase: 'my-recreated-lz-db' },
  );
  assert.equal(entries[0].name, 'user_thresholds'); // parent first
  const notifyIdx = entries.findIndex((e) => e.name === 'notify_state');
  assert.ok(notifyIdx > 0);
  const lz = entries.at(-1);
  assert.deepEqual([lz.name, lz.database], ['lz_alert_state', 'my-recreated-lz-db']);
  const sql = readFileSync(entries[0].file, 'utf8');
  assert.match(sql, /^DELETE FROM "user_thresholds";$/m);
  assert.ok(path.isAbsolute(entries[0].file)); // printed commands must survive the cd-subshell
});

test('hold↔audit reconciliation catches snapshot races in both directions', () => {
  const doc = `legal-holds/${'c'.repeat(64)}.pdf`;
  const reason = 'Court order 42/2026';
  const holdsWith = (rows) =>
    tableFixture(
      'diag_legal_holds',
      ['wallet_hash', 'legal_doc_ref', 'hold_reason', 'disclosure_allowed', 'disclosure_note'],
      rows.map((r) => ({ disclosure_allowed: 0, disclosure_note: null, ...r })),
    );
  const auditWith = (rows) =>
    tableFixture(
      'diag_legal_hold_audit',
      ['id', 'at', 'action', 'wallet_hash', 'legal_doc_ref', 'detail'],
      rows,
    );
  const arch = (holds, audit) => ({ d1: { archive: [holds, audit] } });

  // Consistent pair: place then still held, matching document.
  const okPair = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, hold_reason: reason }]),
    auditWith([{ id: 1, at: 100, action: 'place', wallet_hash: 'w1', legal_doc_ref: doc, detail: reason }]),
  );
  assert.deepEqual(reconcileLegalHolds(okPair), []);

  // place audit, no hold row → a required erasure block would vanish.
  const placeNoHold = arch(
    holdsWith([]),
    auditWith([{ id: 1, at: 100, action: 'place', wallet_hash: 'w1', legal_doc_ref: doc, detail: reason }]),
  );
  assert.match(reconcileLegalHolds(placeNoHold)[0].problem, /omits/);

  // hold present but the LATEST audit is lift → resurrected hold.
  const liftedButHeld = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, hold_reason: reason }]),
    auditWith([
      { id: 1, at: 100, action: 'place', wallet_hash: 'w1', legal_doc_ref: doc, detail: reason },
      { id: 2, at: 200, action: 'lift', wallet_hash: 'w1', legal_doc_ref: null, detail: '' },
    ]),
  );
  assert.match(reconcileLegalHolds(liftedButHeld)[0].problem, /resurrects/);

  // hold document differs from its latest place audit.
  const docDrift = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: `legal-holds/${'d'.repeat(64)}.pdf`, hold_reason: reason }]),
    auditWith([{ id: 1, at: 100, action: 'place', wallet_hash: 'w1', legal_doc_ref: doc, detail: reason }]),
  );
  assert.match(reconcileLegalHolds(docDrift)[0].problem, /differs/);

  // hold with no audit history at all — the writer always appends one.
  const orphanHold = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, hold_reason: reason }]),
    auditWith([]),
  );
  assert.match(reconcileLegalHolds(orphanHold)[0].problem, /no place\/lift audit/);
});

test('disclosure state replays from the audit, not from the hold row alone', () => {
  const doc = `legal-holds/${'c'.repeat(64)}.pdf`;
  const reason = 'Court order 42/2026';
  const holdsWith = (rows) =>
    tableFixture(
      'diag_legal_holds',
      ['wallet_hash', 'legal_doc_ref', 'hold_reason', 'disclosure_allowed', 'disclosure_note'],
      rows.map((r) => ({ hold_reason: reason, ...r })),
    );
  const auditWith = (rows) =>
    tableFixture(
      'diag_legal_hold_audit',
      ['id', 'at', 'action', 'wallet_hash', 'legal_doc_ref', 'detail'],
      rows,
    );
  const arch = (holds, audit) => ({ d1: { archive: [holds, audit] } });
  // A place audit's detail IS the raw holdReason (the writer binds
  // the same value into hold_reason) — non-empty, since the parser
  // rejects a placement without one.
  const place = (id, at, ref = doc) =>
    ({ id, at, action: 'place', wallet_hash: 'w1', legal_doc_ref: ref, detail: reason });
  const lift = (id, at) =>
    ({ id, at, action: 'lift', wallet_hash: 'w1', legal_doc_ref: null, detail: '' });
  const setDisc = (id, at, detail) =>
    ({ id, at, action: 'set-disclosure', wallet_hash: 'w1', legal_doc_ref: null, detail });

  // Consistent: the hold reflects the latest set-disclosure.
  const consistent = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, disclosure_allowed: 1, disclosure_note: 'Retained under subpoena' }]),
    auditWith([place(1, 100), setDisc(2, 200, 'disclosure_allowed=1; note=Retained under subpoena')]),
  );
  assert.deepEqual(reconcileLegalHolds(consistent), []);

  // Revoke landed between the two exports: holds still says 1 but the
  // latest audit turned disclosure off — restoring would surface a
  // gagged hold's note.
  const revokedRace = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, disclosure_allowed: 1, disclosure_note: 'Retained under subpoena' }]),
    auditWith([
      place(1, 100),
      setDisc(2, 200, 'disclosure_allowed=1; note=Retained under subpoena'),
      setDisc(3, 300, 'disclosure_allowed=0; note='),
    ]),
  );
  assert.match(reconcileLegalHolds(revokedRace)[0].problem, /disclosure/);

  // Same flag, drifted note — still not one consistent moment.
  const noteDrift = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, disclosure_allowed: 1, disclosure_note: 'old wording' }]),
    auditWith([place(1, 100), setDisc(2, 200, 'disclosure_allowed=1; note=new wording')]),
  );
  assert.match(reconcileLegalHolds(noteDrift)[0].problem, /disclosure/);

  // A set-disclosure BEFORE the last lift died with the deleted row:
  // the re-placed hold's fresh 0/NULL default is the expected state.
  const rePlaced = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, disclosure_allowed: 0, disclosure_note: null }]),
    auditWith([
      place(1, 100),
      setDisc(2, 150, 'disclosure_allowed=1; note=short-lived'),
      lift(3, 200),
      place(4, 300),
    ]),
  );
  assert.deepEqual(reconcileLegalHolds(rePlaced), []);

  // …and a hold claiming disclosure with NO surviving set-disclosure
  // audit is flagged, whatever pre-lift history exists.
  const armedFromNowhere = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, disclosure_allowed: 1, disclosure_note: 'short-lived' }]),
    auditWith([
      place(1, 100),
      setDisc(2, 150, 'disclosure_allowed=1; note=short-lived'),
      lift(3, 200),
      place(4, 300),
    ]),
  );
  assert.match(reconcileLegalHolds(armedFromNowhere)[0].problem, /disclosure/);

  // Off-format detail can't be verified — fail, don't guess.
  const mangledDetail = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, disclosure_allowed: 0, disclosure_note: null }]),
    auditWith([place(1, 100), setDisc(2, 200, 'oops not the writer format')]),
  );
  assert.match(reconcileLegalHolds(mangledDetail)[0].problem, /structured format/);

  // A set-disclosure while NO hold existed is impossible in production
  // (the endpoint 404s without appending) — flagged outright, not
  // silently treated as the expected state (r9). Before the first
  // place…
  const discBeforePlace = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, disclosure_allowed: 1, disclosure_note: 'planted' }]),
    auditWith([setDisc(1, 50, 'disclosure_allowed=1; note=planted'), place(2, 100)]),
  );
  assert.ok(reconcileLegalHolds(discBeforePlace).some((p) => /no hold existed/.test(p.problem)));

  // …and in the gap between a lift and the fresh re-place.
  const discInGap = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, disclosure_allowed: 1, disclosure_note: 'planted' }]),
    auditWith([
      place(1, 100),
      lift(2, 200),
      setDisc(3, 250, 'disclosure_allowed=1; note=planted'),
      place(4, 300),
    ]),
  );
  assert.ok(reconcileLegalHolds(discInGap).some((p) => /no hold existed/.test(p.problem)));
});

test('hold reason replays from the latest placement audit (r9)', () => {
  const doc = `legal-holds/${'c'.repeat(64)}.pdf`;
  const holdsWith = (rows) =>
    tableFixture(
      'diag_legal_holds',
      ['wallet_hash', 'legal_doc_ref', 'hold_reason', 'disclosure_allowed', 'disclosure_note'],
      rows.map((r) => ({ disclosure_allowed: 0, disclosure_note: null, ...r })),
    );
  const auditWith = (rows) =>
    tableFixture(
      'diag_legal_hold_audit',
      ['id', 'at', 'action', 'wallet_hash', 'legal_doc_ref', 'detail'],
      rows,
    );
  const arch = (holds, audit) => ({ d1: { archive: [holds, audit] } });
  const place = (id, at, reason) =>
    ({ id, at, action: 'place', wallet_hash: 'w1', legal_doc_ref: doc, detail: reason });

  // Consistent: the hold cites the same reason its latest placement
  // audited.
  const consistent = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, hold_reason: 'Court order 42/2026' }]),
    auditWith([place(1, 100, 'Court order 42/2026')]),
  );
  assert.deepEqual(reconcileLegalHolds(consistent), []);

  // Re-place with a changed reason landed between the two exports:
  // the hold still cites the superseded order.
  const staleReason = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, hold_reason: 'Court order 42/2026' }]),
    auditWith([place(1, 100, 'Court order 42/2026'), place(2, 200, 'Court order 77/2026')]),
  );
  assert.match(reconcileLegalHolds(staleReason)[0].problem, /reason/);

  // '' on BOTH sides is NOT a consistent pair: the production parser
  // rejects a placement without a non-empty reason, so a gutted
  // reason+detail is an impossible record, never a match (r10).
  const guttedPair = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, hold_reason: '' }]),
    auditWith([place(1, 100, '')]),
  );
  assert.match(reconcileLegalHolds(guttedPair)[0].problem, /impossible/);

  // …and a NULL detail must not be normalized into a comparable ''.
  const nullDetail = arch(
    holdsWith([{ wallet_hash: 'w1', legal_doc_ref: doc, hold_reason: '' }]),
    auditWith([place(1, 100, null)]),
  );
  assert.match(reconcileLegalHolds(nullDetail)[0].problem, /impossible/);
});

test('loan_orphans: a duplicate move_id or a move_id of any other shape is refused (#2636 r5)', () => {
  const cols = ['id', 'move_id', 'chain_id', 'loan_id', 'from_status', 'row_json', 'related_json'];
  const a = '0a1b2c3d-0000-4000-8000-000000000001';
  const b = '0a1b2c3d-0000-4000-8000-000000000002';
  const entry = (id, move_id, over = {}) => ({
    id,
    move_id,
    chain_id: 84532,
    loan_id: 7,
    from_status: 'active',
    row_json: JSON.stringify({ chain_id: 84532, loan_id: 7, status: 'active' }),
    related_json: JSON.stringify({
      activity_events: [{ orphan_rowid: 3, chain_id: 84532, loan_id: 7 }],
      loan_participants: [],
      notifications: [],
    }),
    ...over,
  });
  assert.match(tableToSql(tableFixture('loan_orphans', cols, [entry(1, a), entry(2, b)])), /VALUES/);
  // Distinct primary keys, one move_id: the UNIQUE constraint would fail mid-batch.
  assert.throws(() => tableToSql(tableFixture('loan_orphans', cols, [entry(1, a), entry(2, a)])), /duplicate unique key \(move_id\)/);
  // The operator's review command quotes move_id, so only the writer's shape is restored.
  assert.throws(() => tableToSql(tableFixture('loan_orphans', cols, [entry(1, "x' OR 1=1 --")])), /move_id is not the shape/);
  // #2636 r6 — the payloads must be able to put the withdrawal back.
  const bad = (over, re) => assert.throws(() => tableToSql(tableFixture('loan_orphans', cols, [entry(1, a, over)])), re);
  bad({ row_json: 'not json' }, /not JSON/);
  bad({ row_json: JSON.stringify({ chain_id: 84532, loan_id: 8, status: 'active' }) }, /different chain or loan/);
  bad({ row_json: JSON.stringify({ chain_id: 84532, loan_id: 7, status: 'repaid' }) }, /status differs/);
  bad({ related_json: JSON.stringify({ activity_events: [] }) }, /must hold exactly/);
  bad(
    { related_json: JSON.stringify({ activity_events: [{ chain_id: 84532, loan_id: 7 }], loan_participants: [], notifications: [] }) },
    /orphan_rowid/,
  );
  bad(
    { related_json: JSON.stringify({ activity_events: [], loan_participants: [{ orphan_rowid: 1, chain_id: 84532, loan_id: 9 }], notifications: [] }) },
    /different chain or loan/,
  );
});

// #1481 — the hybrid tables: the user's part is restored, the chain
// projection is the §6 replay's.
const SIGNED_OFFER_COLUMNS = [
  'chain_id', 'order_hash', 'signer', 'order_json', 'signature',
  'offer_type', 'lending_asset', 'collateral_asset', 'duration_days',
  'asset_type', 'collateral_asset_type', 'interest_rate_bps', 'interest_rate_bps_max',
  'amount', 'amount_max', 'collateral_amount', 'collateral_amount_max',
  'fill_mode', 'expires_at', 'deadline', 'nonce', 'public_from', 'min_term_days', 'publication_signature',
  'status', 'filled_amount', 'created_at', 'updated_at', 'offer_set',
];
/** A well-formed order in wire form, and the row the indexer route stores
 *  for it (the shared rule, packages/lib/src/signedOfferWire.mjs). */
function signedOrder(over = {}) {
  return {
    offerType: '0', lendingAsset: `0x${'1'.repeat(40)}`, amount: '1000', amountMax: '0',
    interestRateBps: '500', interestRateBpsMax: '0', collateralAsset: `0x${'2'.repeat(40)}`,
    collateralAmount: '2000', collateralAmountMax: '0', durationDays: '30', assetType: '0',
    collateralAssetType: '0', tokenId: '0', quantity: '0', collateralTokenId: '0',
    collateralQuantity: '0', prepayAsset: `0x${'0'.repeat(40)}`, allowsPartialRepay: true,
    allowsPrepayListing: false, allowsParallelSale: false, expiresAt: '0', fillMode: '0',
    periodicInterestCadence: '0', refinanceTargetLoanId: '0', useFullTermInterest: false,
    lifecycleFlex: '0', integrator: `0x${'0'.repeat(40)}`,
    creatorFull: false, creatorMaxCStar: '0', creatorAllowFullDowngrade: false,
    maxTreasuryFeeBps: '200', maxLoanInitiationFeeBps: '20',
    allowedTaker: `0x${'0'.repeat(40)}`, coSigner: `0x${'0'.repeat(40)}`,
    signer: `0x${'c'.repeat(40)}`, nonce: '0', deadline: '0',
    ...NO_COLLECTION,
    ...NO_RATE_LINK,
    // #4475 — the borrower's bound on the opening stamp; "no bound".
    minLiquidationLtvBps: '0', maxLiqDiscountBps: '10000', dueBy: '0',
    ...NO_TAKER_LIST,
    ...NO_PRICE_LIMIT,
    settingsVersion: '0',
    lendingAssetIlliquid: false,
    collateralAssetIlliquid: false,
    ...over,
  };
}
function signedOfferRow(over = {}, order = signedOrder()) {
  return {
    chain_id: 84532, order_hash: `0x${'b'.repeat(64)}`,
    order_json: canonicalOrderJson(order), signature: `0x${'D'.repeat(130)}`,
    ...signedOfferColumns(order),
    publication_signature: null,
    status: 'filled', filled_amount: '1000', created_at: 10, updated_at: 20, offer_set: null,
    ...over,
  };
}
test('signed_offers: the signed order is restored, its lifecycle is reset for the replay (#1481)', () => {
  const batch = tableToBatch(tableFixture('signed_offers', SIGNED_OFFER_COLUMNS, [
    signedOfferRow(),
    signedOfferRow({ order_hash: `0x${'a'.repeat(64)}`, status: 'cancelled', filled_amount: '400' }),
  ]));
  assert.equal(batch.imported, 2);
  // Every row goes in as an unfilled live offer; the order and signature verbatim.
  assert.equal((batch.sql.match(/'active', '0', 10, 20, NULL\);/g) ?? []).length, 2);
  assert.doesNotMatch(batch.sql, /'filled'|'cancelled'|'1000', 10|'400'/);
  assert.match(batch.sql, new RegExp(`'0x${'D'.repeat(130)}'`));
  // Shapes the route writes, and nothing else.
  const bad = (over, re) =>
    assert.throws(() => tableToSql(tableFixture('signed_offers', SIGNED_OFFER_COLUMNS, [signedOfferRow(over)])), re);
  bad({ order_hash: `0x${'B'.repeat(64)}` }, /order_hash is not the shape/);
  bad({ signer: "x' OR 1=1 --" }, /signer is not the shape/);
  bad({ signature: `0x${'d'.repeat(131)}` }, /signature is not one the route stores/);
  assert.match(tableToSql(tableFixture('signed_offers', SIGNED_OFFER_COLUMNS, [signedOfferRow({ signature: `0x${'d'.repeat(128)}` })])), /VALUES/);
});

test('signed_offers: an order held for a named wallet is never restored into the public book (#4810)', () => {
  const held = signedOrder({ allowedTaker: `0x${'e'.repeat(40)}` });
  const restore = (over) => tableToSql(tableFixture('signed_offers', SIGNED_OFFER_COLUMNS, [signedOfferRow({ publication_signature: `0x${'a'.repeat(130)}`, ...over }, held)]));
  // As the route stored it: never public.
  assert.match(restore({}), /VALUES/);
  // An archive that says it was public from the start is refused.
  assert.throws(() => restore({ public_from: 0 }), /public_from/);
});
test('signed_offers: only an order a taker can replay, in the form the route stores it, is restored (#1481)', () => {
  const restore = (row) => tableToSql(tableFixture('signed_offers', SIGNED_OFFER_COLUMNS, [row]));
  const order = signedOrder();
  const json = canonicalOrderJson(order);
  // Codex #2900 r1: malformed JSON would make the book's json_extract throw.
  assert.throws(() => restore(signedOfferRow({ order_json: 'not-json' })), /order_json is not JSON/);
  assert.throws(() => restore(signedOfferRow({ order_json: '[1]' })), /order_json is not an object/);
  assert.throws(() => restore(signedOfferRow({ order_json: '{"amount":"1"}' })), /order_json lacks offerType/);
  assert.throws(
    () => restore(signedOfferRow({ order_json: JSON.stringify({ extra: 1, ...order }) })),
    /unknown field extra/,
  );
  // Each field in its wire form.
  const withField = (field, value) => signedOfferRow({}, { ...order, [field]: value });
  assert.throws(() => restore(withField('amount', 1000)), /amount is not a canonical decimal string/);
  assert.throws(() => restore(withField('amount', '01000')), /amount is not a canonical decimal string/);
  assert.throws(() => restore(withField('offerType', '256')), /offerType is not within uint8/);
  assert.throws(() => restore(withField('allowsPartialRepay', 'true')), /allowsPartialRepay is not a boolean/);
  assert.throws(
    () => restore(signedOfferRow({ order_json: JSON.stringify({ ...order, lendingAsset: `0x${'A'.repeat(40)}` }) })),
    /lendingAsset is not a lowercase address/,
  );
  // The canonical bytes, not merely an equivalent object.
  assert.throws(() => restore(signedOfferRow({ order_json: JSON.stringify(JSON.parse(json), null, 1) })), /canonical form/);
  const reordered = JSON.stringify({ lendingAsset: order.lendingAsset, ...order });
  assert.throws(() => restore(signedOfferRow({ order_json: reordered })), /canonical form/);
  // A market column must be the order's own field, or the book shows one
  // offer and the taker fills another.
  assert.throws(() => restore(signedOfferRow({ amount: '9999' })), /amount is "9999" but the order says "1000"/);
  assert.throws(() => restore(signedOfferRow({ signer: `0x${'d'.repeat(40)}` })), /signer is .* but the order says/);
  assert.throws(() => restore(signedOfferRow({ duration_days: '30' })), /duration_days is "30" but the order says 30/);
  // #3327 part 2: a set order's placement, in the canonical form the route
  // writes, or nothing; anything else is a set offer no taker can fill.
  const placement = JSON.stringify({ others: [`0x${'e'.repeat(64)}`], index: 1 });
  assert.match(restore(signedOfferRow({ offer_set: placement })), new RegExp(`'${placement.replace(/[[\]{}]/g, '\\$&')}'`));
  assert.throws(() => restore(signedOfferRow({ offer_set: 'nope' })), /offer_set is not JSON/);
  assert.throws(() => restore(signedOfferRow({ offer_set: '{"others":[],"index":0}' })), /offer_set is not a placement \(set-size\)/);
  assert.throws(
    () => restore(signedOfferRow({ offer_set: JSON.stringify({ index: 1, others: [`0x${'e'.repeat(64)}`] }) })),
    /offer_set is not in canonical form/,
  );
  assert.throws(() => restore(signedOfferRow({ offer_set: 7 })), /offer_set is not text/);
  // The fixture itself is the route's form.
  assert.match(restore(signedOfferRow()), /VALUES/);
});

test('signed_offers: every signature the route stores is restored, and the consent an order needs is there (#4944 r4)', () => {
  const restore = (over, order) => tableToBatch(tableFixture('signed_offers', SIGNED_OFFER_COLUMNS, [signedOfferRow(over, order)])).imported;
  const refused = (over, order, re) => assert.throws(() => restore(over, order), re);
  const wrapped = `0x${'ab'.repeat(40)}${'6492'.repeat(16)}`;
  // A contract account's signature: empty, short, long, up to the cap.
  for (const signature of ['0x', '0xab', `0x${'ab'.repeat(300)}`, `0x${'ab'.repeat(4096)}`]) assert.equal(restore({ signature }), 1);
  const placement = JSON.stringify({ others: [`0x${'e'.repeat(64)}`], index: 1 });
  assert.equal(restore({ signature: '0x', offer_set: placement }), 1);
  for (const signature of ['', '0xa', '0xzz', `0x${'ab'.repeat(4097)}`, wrapped, null]) refused({ signature }, undefined, /signature is not one/);
  // A named wallet, or a list, opening to all later: NULL is no consent, `0x` is one.
  for (const held of [
    signedOrder({ allowedTaker: `0x${'e'.repeat(40)}`, openToAllAt: '2000000000' }),
    signedOrder({ takerRoot: `0x${'7'.repeat(64)}`, openToAllAt: '2000000000' }),
  ]) {
    assert.equal(restore({ publication_signature: '0x' }, held), 1);
    assert.equal(restore({ publication_signature: `0x${'ab'.repeat(65)}` }, held), 1);
    refused({ publication_signature: null }, held, /publication_signature is missing/);
    // The route keeps such an order only when it was signed alone (#4944 r6).
    refused({ publication_signature: '0x', offer_set: placement }, held, /only signed alone/);
    refused({ publication_signature: wrapped }, held, /publication_signature is not one/);
  }
  refused({ publication_signature: '0x' }, undefined, /open to everyone and needs none/);
});

test('loan_orphans: an entry with the rental rows the move keeps since #3882 is restored, and one from before it (#4944 r4)', () => {
  const entry = (related) => ({
    id: 1, move_id: '0a1b2c3d-0a1b-4c2d-8e3f-0a1b2c3d4e5f', chain_id: 1, diamond: '0xd', loan_id: 7, from_status: 'active',
    observed_block: 9, withdrawn_at: 10, row_json: JSON.stringify({ chain_id: 1, loan_id: 7, status: 'active' }),
    related_json: JSON.stringify(related), reviewed_at: null,
  });
  const restore = (related) => tableToBatch(tableFixture('loan_orphans', Object.keys(entry({})), [entry(related)])).imported;
  const first = { activity_events: [], loan_participants: [], notifications: [] };
  assert.equal(restore(first), 1);
  assert.equal(restore({ ...first, rental_rights: [{ orphan_rowid: 1, chain_id: 1, loan_id: 7 }] }), 1);
  assert.throws(() => restore({ ...first, rental_rights: [{ orphan_rowid: 1, chain_id: 1, loan_id: 8 }] }), /rental_rights has a row about a different/);
  assert.throws(() => restore({ ...first, other: [] }), /must hold exactly/);
  assert.throws(() => restore({ activity_events: [], notifications: [], rental_rights: [] }), /must hold exactly/);
});

const WITHDRAWAL_COLUMNS = ['chain_id', 'order_hash', 'withdrawn_at'];
/** The row the release before this one stored: the 55-field order it signed. */
function previousOfferRow(over = {}, order = signedOrder()) {
  const older = Object.fromEntries(Object.entries(JSON.parse(canonicalOrderJson(order))).filter(([k]) => !SIGNED_OFFER_ADDED_FIELDS.includes(k)));
  return { ...signedOfferRow({ order_hash: `0x${'9'.repeat(64)}` }, order), order_json: JSON.stringify(older), ...over };
}
const OLD_FORMAT = 'signed in an earlier release’s order format, which the contract no longer accepts';

test('signed_offers: an order the previous release stored is set aside and counted, never a refused restore (#4944 r3)', () => {
  const restore = (rows) => tableToBatch(tableFixture('signed_offers', SIGNED_OFFER_COLUMNS, rows));
  const batch = restore([previousOfferRow(), signedOfferRow()]);
  assert.equal(batch.imported, 1);
  assert.deepEqual(batch.setAside, { [OLD_FORMAT]: 1 });
  assert.doesNotMatch(batch.sql, /0x9{64}/);
  // One naming a wallet.
  const named = signedOrder({ allowedTaker: `0x${'e'.repeat(40)}` });
  assert.equal(restore([previousOfferRow({ publication_signature: `0x${'a'.repeat(130)}` }, named)]).imported, 0);
  // Anything else is still refused: a current order without its figure, an
  // order missing only some of the new fields, a changed column, a bad field.
  assert.throws(() => restore([signedOfferRow({ min_term_days: null })]), /min_term_days is null but the order says 1/);
  const { settingsVersion: _d, ...noVersion } = JSON.parse(canonicalOrderJson(signedOrder()));
  assert.throws(() => restore([signedOfferRow({ order_json: JSON.stringify(noVersion) })]), /order_json lacks settingsVersion/);
  assert.throws(() => restore([previousOfferRow({ amount: '9' })]), /refusing to restore it/);
  assert.throws(() => restore([previousOfferRow({ min_term_days: 7 })]), /refusing to restore it/);
  assert.throws(() => restore([previousOfferRow({ order_json: '{"amount":"1"}' })]), /refusing to restore it/);
  // A shape no route stores is not the earlier release's row either.
  assert.throws(() => restore([previousOfferRow({ signature: '0x1' })]), /refusing to restore it/);
  // A contract account's, `0x` included, is (#4944 r4).
  assert.equal(restore([previousOfferRow({ signature: '0x' })]).imported, 0);
});

test('an order its maker withdrew is not restored, though the archive holds both (#4944 r3)', () => {
  const dir = outDir();
  const kept = `0x${'a'.repeat(64)}`;
  const gone = `0x${'b'.repeat(64)}`;
  const entries = convertD1(
    {
      version: 1,
      d1: {
        archive: [
          ...baselineArchive(),
          tableFixture('signed_offers', SIGNED_OFFER_COLUMNS, [signedOfferRow({ order_hash: gone }), signedOfferRow({ order_hash: kept })]),
          // The same hash withdrawn on another network says nothing about this one.
          tableFixture('signed_offer_withdrawals', WITHDRAWAL_COLUMNS, [
            { chain_id: 84532, order_hash: gone, withdrawn_at: 30 },
            { chain_id: 421614, order_hash: kept, withdrawn_at: 30 },
          ]),
        ],
      },
    },
    dir,
  );
  const signed = entries.find((e) => e.name === 'signed_offers');
  assert.equal(signed.rowCount, 1);
  assert.deepEqual(signed.setAside, { 'withdrawn by its maker': 1 });
  const sql = readFileSync(signed.file, 'utf8');
  assert.match(sql, new RegExp(kept));
  assert.doesNotMatch(sql, new RegExp(gone));
  assert.equal(entries.find((e) => e.name === 'signed_offer_withdrawals').rowCount, 2);
});

test('an archive with signed offers and no withdrawal table is refused (#4810)', () => {
  for (const rows of [[signedOfferRow()], []]) {
    assert.throws(
      () => convertD1({ version: 1, d1: { archive: [...baselineArchive(), tableFixture('signed_offers', SIGNED_OFFER_COLUMNS, rows)] } }, outDir()),
      /carries signed_offers but not signed_offer_withdrawals/,
    );
  }
});

test('convertD1 counts what it imports, and an archive without the hybrid table clears it (#1481)', () => {
  const dir = outDir();
  const entries = convertD1(
    {
      version: 1,
      d1: {
        archive: [
          ...baselineArchive(),
          tableFixture('signed_offers', SIGNED_OFFER_COLUMNS, [signedOfferRow()]),
          tableFixture('signed_offer_withdrawals', WITHDRAWAL_COLUMNS, []),
        ],
      },
    },
    dir,
  );
  const signed = entries.find((e) => e.name === 'signed_offers');
  assert.equal(signed.rowCount, 1);
  assert.equal(signed.tier, 'born-off-chain');
  // An archive from before #1481 carries no signed offers: the live table is
  // cleared rather than kept unvouched for.
  const older = convertD1({ version: 1, d1: { archive: baselineArchive() } }, outDir());
  const cleared = older.find((e) => e.name === 'signed_offers');
  assert.equal(cleared.eraLoss, true);
  assert.match(readFileSync(cleared.file, 'utf8'), /DELETE FROM "signed_offers";/);
});

test('prepay_listing_match_breadcrumbs is not archived: the replay writes every row from its event (#2757)', () => {
  // Since #2757 the PrepayListingMatched handler is the table's only writer,
  // so an archive that carries it is not one this backup produces.
  assert.throws(
    () =>
      convertD1(
        {
          version: 1,
          d1: { archive: [...baselineArchive(), tableFixture('prepay_listing_match_breadcrumbs', ['chain_id', 'tx_hash'], [])] },
        },
        outDir(),
      ),
    /prepay_listing_match_breadcrumbs/,
  );
});

const BACKFILL_COLUMNS = [
  'chain_id', 'day_id', 'stamped', 'schedule_floor', 'recycled_budget',
  'fresh_drawdown', 'absorbed_local', 'absorbed_mirror', 'armed',
  'armed_from_day', 'recorded_at', 'generator_rev',
];

test('recycle_day_backfill is retired: an older archive carrying it EMPTY still converts, and imports nothing for it (#2937)', () => {
  // Every archive written between migration 0047 and #2937 carries the table,
  // always empty (nothing ever wrote it). Refusing those as unknown would make
  // that whole era unrestorable; the table is skipped instead, with no batch
  // and no clear — nothing reads it, and its drop migration removes it.
  const dir = outDir();
  const entries = convertD1(
    {
      version: 1,
      d1: { archive: [...baselineArchive(), tableFixture('recycle_day_backfill', BACKFILL_COLUMNS, [])] },
    },
    dir,
  );
  assert.equal(entries.find((e) => e.name === 'recycle_day_backfill'), undefined);
  assert.equal(existsSync(path.join(dir, 'd1', 'recycle_day_backfill.sql')), false);
  // The rest of the archive restores exactly as it would without it.
  assert.ok(entries.find((e) => e.name === 'user_thresholds'));
  // A current archive, which no longer carries it, gets no clear for it either.
  const current = convertD1({ version: 1, d1: { archive: baselineArchive() } }, outDir());
  assert.equal(current.find((e) => e.name === 'recycle_day_backfill'), undefined);
});

test('recycle_day_backfill is retired: an archive carrying ROWS for it is refused (#2937)', () => {
  // No writer ever produced a row, so one is unexplained: refused like any
  // other shape the backup cannot produce, before any batch is written.
  const row = {
    chain_id: 8453, day_id: 1, stamped: 1, schedule_floor: '100', recycled_budget: '0',
    fresh_drawdown: '0', absorbed_local: '0', absorbed_mirror: '0', armed: 1,
    armed_from_day: 1, recorded_at: 1700000000, generator_rev: 'x',
  };
  const dir = outDir();
  assert.throws(
    () =>
      convertD1(
        {
          version: 1,
          d1: { archive: [...baselineArchive(), tableFixture('recycle_day_backfill', BACKFILL_COLUMNS, [row])] },
        },
        dir,
      ),
    /retired table recycle_day_backfill/,
  );
  assert.equal(existsSync(path.join(dir, 'd1')), false);
  // A non-zero rowCount over an emptied row list is the same claim.
  const lying = { ...tableFixture('recycle_day_backfill', BACKFILL_COLUMNS, []), rowCount: 3 };
  assert.throws(
    () => convertD1({ version: 1, d1: { archive: [...baselineArchive(), lying] } }, outDir()),
    /retired table recycle_day_backfill/,
  );
  // Retirement is per section: the legacy lz section never exported it.
  assert.throws(
    () =>
      convertD1(
        {
          version: 1,
          d1: {
            archive: baselineArchive(),
            lzAlerts: [tableFixture('recycle_day_backfill', BACKFILL_COLUMNS, [])],
          },
        },
        outDir(),
      ),
    /which the backup never exports to this section/,
  );
});

test('duplicate archived primary keys are rejected before any batch is emitted (r12)', () => {
  // Single-column key.
  const dup = tableFixture(
    'telegram_links', ['code'],
    [{ code: '111111' }, { code: '111111' }],
  );
  assert.throws(() => tableToSql(dup), /duplicate primary key/);

  // Composite key: same wallet on different chains is legitimate…
  const okComposite = tableFixture(
    'user_thresholds', ['wallet', 'chain_id'],
    [{ wallet: '0xa', chain_id: 1 }, { wallet: '0xa', chain_id: 8453 }],
  );
  assert.match(tableToSql(okComposite), /VALUES/);

  // …the same (wallet, chain_id) tuple twice is not — and the key
  // comes from the TRUSTED per-table map, so clearing the archive's
  // own pk ordinals (no pks passed here at all) cannot empty the
  // check (r15).
  const dupComposite = tableFixture(
    'user_thresholds', ['wallet', 'chain_id'],
    [{ wallet: '0xa', chain_id: 8453 }, { wallet: '0xa', chain_id: 8453 }],
  );
  assert.throws(() => tableToSql(dupComposite), /duplicate primary key/);

  // A known table whose schema lacks its trusted key column cannot be
  // verified at all — fatal, not skipped.
  const noKey = tableFixture('telegram_links', ['wallet'], [{ wallet: '0xa' }]);
  assert.throws(() => tableToSql(noKey), /lacks primary-key/);

  // Unknown tables (re-derivable tier) still use the archived
  // ordinals when present.
  const lzDup = tableFixture(
    'lz_alert_state', ['k'],
    [{ k: 1 }, { k: 1 }],
    { k: 1 },
  );
  assert.throws(() => tableToSql(lzDup), /duplicate primary key/);
});

test('planted symlink staging directories are refused (r15)', () => {
  const dir = outDir();
  const elsewhere = outDir();
  // restore/d1 pre-planted as a symlink to another directory: the
  // batches would land outside the staging tree while every printed
  // path claims otherwise.
  symlinkSync(elsewhere, path.join(dir, 'd1'));
  assert.throws(
    () => convertD1({ version: 1, d1: { archive: baselineArchive() } }, dir),
    /symlink/,
  );
  const dir2 = outDir();
  symlinkSync(elsewhere, path.join(dir2, 'r2'));
  assert.throws(
    () =>
      materializeR2(
        { version: 1, d1: {}, r2: { objects: [r2Fixture(Buffer.from('%PDF-1.4 x'))] } },
        dir2,
      ),
    /symlink/,
  );
});

test('decrypted restore material is staged owner-only (r12)', () => {
  const dir = outDir();
  const mode = (p) => statSync(p).mode & 0o777;
  const entries = convertD1({ version: 1, d1: { archive: baselineArchive() } }, dir);
  assert.equal(mode(entries[0].file), 0o600);
  assert.equal(mode(path.dirname(entries[0].file)), 0o700);
  const written = materializeR2(
    { version: 1, d1: {}, r2: { objects: [r2Fixture(Buffer.from('%PDF-1.4 fixture'))] } },
    dir,
  );
  assert.equal(mode(written[0].local), 0o600);
  assert.equal(mode(path.dirname(written[0].local)), 0o700);

  // A REUSED staging tree must be tightened too: creation-time mode
  // options only apply to new inodes (r13) — and reused FILES must be
  // recreated, not written through, since chmod cannot revoke a
  // descriptor another account already holds on the old inode (r14).
  chmodSync(entries[0].file, 0o644);
  chmodSync(path.dirname(entries[0].file), 0o755);
  chmodSync(written[0].local, 0o644);
  chmodSync(path.dirname(written[0].local), 0o755);
  // Model the attack: another account pre-opened the loose files.
  // Holding the fds pins the old inodes, so a genuine recreation MUST
  // land on different inodes — and the held descriptors never see the
  // new plaintext.
  const staleSqlFd = openSync(entries[0].file, 'r');
  const stalePdfFd = openSync(written[0].local, 'r');
  convertD1({ version: 1, d1: { archive: baselineArchive() } }, dir);
  materializeR2(
    { version: 1, d1: {}, r2: { objects: [r2Fixture(Buffer.from('%PDF-1.4 fixture'))] } },
    dir,
  );
  assert.equal(mode(entries[0].file), 0o600);
  assert.equal(mode(path.dirname(entries[0].file)), 0o700);
  assert.equal(mode(written[0].local), 0o600);
  assert.equal(mode(path.dirname(written[0].local)), 0o700);
  assert.notEqual(statSync(entries[0].file).ino, fstatSync(staleSqlFd).ino);
  assert.notEqual(statSync(written[0].local).ino, fstatSync(stalePdfFd).ino);
  closeSync(staleSqlFd);
  closeSync(stalePdfFd);
});

test('an archived schema that omits a live column is rejected (r13)', () => {
  const dir = outDir();
  const tables = baselineArchive();
  const ut = tables.find((t) => t.name === 'user_thresholds');
  // Drop tg_chat_id from schema AND rows — internally consistent, and
  // without the check it converts to valid SQL that silently NULLs
  // every chat id (no more Telegram alerts).
  ut.schema = ut.schema.filter((c) => c.name !== 'tg_chat_id');
  ut.rows = ut.rows.map(({ tg_chat_id: _drop, ...rest }) => rest);
  assert.throws(
    () => convertD1({ version: 1, d1: { archive: tables } }, dir),
    /omits live column\(s\) tg_chat_id/,
  );

  // Extra archived columns are allowed — a newer-era archive must not
  // be rejected by an older converter (import fails loudly if the
  // live schema truly lacks them).
  const extra = baselineArchive();
  const ut2 = extra.find((t) => t.name === 'user_thresholds');
  ut2.schema = [...ut2.schema, { cid: ut2.schema.length, name: 'future_column', type: 'TEXT', notnull: 0, pk: 0 }];
  ut2.rows = ut2.rows.map((r) => ({ ...r, future_column: null }));
  assert.ok(convertD1({ version: 1, d1: { archive: extra } }, dir).length > 0);
});

test('legal rows must match the writer column shapes exactly (r11)', () => {
  const hash = 'a'.repeat(64);
  const admin = `0x${'b'.repeat(40)}`;
  const doc = `legal-holds/${'c'.repeat(64)}.pdf`;
  const holdsWith = (rows) =>
    tableFixture(
      'diag_legal_holds',
      ['wallet_hash', 'legal_doc_ref', 'hold_reason', 'disclosure_allowed', 'disclosure_note', 'created_at', 'updated_at'],
      rows,
    );
  const auditWith = (rows) =>
    tableFixture(
      'diag_legal_hold_audit',
      ['id', 'at', 'action', 'wallet_hash', 'admin_wallet', 'legal_doc_ref', 'detail'],
      rows,
    );
  const arch = (holds, audit) => ({ d1: { archive: [holds, audit] } });
  const goodHold = { wallet_hash: hash, legal_doc_ref: doc, hold_reason: 'Court order', disclosure_allowed: 0, disclosure_note: null, created_at: 100, updated_at: 100 };
  const goodPlace = { id: 1, at: 100, action: 'place', wallet_hash: hash, admin_wallet: admin, legal_doc_ref: doc, detail: 'Court order' };

  // Canonical rows pass.
  assert.deepEqual(invalidLegalRowShapes(arch(holdsWith([goodHold]), auditWith([goodPlace]))), []);

  // Malformed wallet_hash on BOTH sides still fails — '' and uppercase
  // are restorable TEXT but production would never find the row.
  for (const bad of ['', 'A'.repeat(64), null]) {
    const problems = invalidLegalRowShapes(
      arch(
        holdsWith([{ ...goodHold, wallet_hash: bad }]),
        auditWith([{ ...goodPlace, wallet_hash: bad }]),
      ),
    );
    assert.equal(problems.length, 2, JSON.stringify(bad));
    assert.match(problems[0].problem, /wallet_hash/);
  }

  // admin_wallet attribution cannot be erased or forged.
  for (const bad of ['', '0x' + 'B'.repeat(40), null, 'not-an-address']) {
    const problems = invalidLegalRowShapes(arch(holdsWith([goodHold]), auditWith([{ ...goodPlace, admin_wallet: bad }])));
    assert.match(problems[0].problem, /admin_wallet/, JSON.stringify(bad));
  }

  // disclosure_allowed must be exactly 0/1 — NULL must not pass as 0.
  const nullFlag = invalidLegalRowShapes(arch(holdsWith([{ ...goodHold, disclosure_allowed: null }]), auditWith([goodPlace])));
  assert.match(nullFlag[0].problem, /disclosure_allowed/);

  // A gutted HISTORICAL placement is caught even when a later,
  // well-formed placement is the latest action.
  const guttedHistory = invalidLegalRowShapes(
    arch(
      holdsWith([goodHold]),
      auditWith([
        { ...goodPlace, id: 1, at: 100, detail: '' },
        { ...goodPlace, id: 2, at: 200, detail: 'Court order' },
      ]),
    ),
  );
  assert.equal(guttedHistory.length, 1);
  assert.match(guttedHistory[0].problem, /legal basis/);

  // hold_reason on the register itself must be non-empty too.
  const guttedReason = invalidLegalRowShapes(arch(holdsWith([{ ...goodHold, hold_reason: '' }]), auditWith([goodPlace])));
  assert.match(guttedReason[0].problem, /hold_reason/);
});

test('legal timestamps, ids, ordering and every set-disclosure detail match the writer (#1489)', () => {
  const hash = 'a'.repeat(64);
  const admin = `0x${'b'.repeat(40)}`;
  const doc = `legal-holds/${'c'.repeat(64)}.pdf`;
  const holdsWith = (rows) =>
    tableFixture(
      'diag_legal_holds',
      ['wallet_hash', 'legal_doc_ref', 'hold_reason', 'disclosure_allowed', 'disclosure_note', 'created_at', 'updated_at'],
      rows,
    );
  const auditWith = (rows) =>
    tableFixture(
      'diag_legal_hold_audit',
      ['id', 'at', 'action', 'wallet_hash', 'admin_wallet', 'legal_doc_ref', 'detail'],
      rows,
    );
  const arch = (holds, audit) => ({ d1: { archive: [holds, audit] } });
  const goodHold = { wallet_hash: hash, legal_doc_ref: doc, hold_reason: 'Court order', disclosure_allowed: 1, disclosure_note: 'Kept by law', created_at: 100, updated_at: 300 };
  const place = { id: 1, at: 100, action: 'place', wallet_hash: hash, admin_wallet: admin, legal_doc_ref: doc, detail: 'Court order' };
  const disc = (id, at, detail) => ({ id, at, action: 'set-disclosure', wallet_hash: hash, admin_wallet: admin, legal_doc_ref: null, detail });
  const good = [place, disc(2, 200, 'disclosure_allowed=0; note='), disc(3, 300, 'disclosure_allowed=1; note=Kept by law')];
  const shapes = (holds, audit) => invalidLegalRowShapes(arch(holdsWith(holds), auditWith(audit)));

  // The canonical history passes, including a superseded disclosure row.
  assert.deepEqual(shapes([goodHold], good), []);

  // Hold timestamps: positive integers, created_at not after updated_at.
  for (const bad of [null, 0, -5, 1.5, '100']) {
    const p = shapes([{ ...goodHold, created_at: bad }], good);
    assert.equal(p.length, 1, JSON.stringify(bad));
    assert.match(p[0].problem, /created_at/);
  }
  const inverted = shapes([{ ...goodHold, created_at: 400 }], good);
  assert.equal(inverted.length, 1);
  assert.match(inverted[0].problem, /after updated_at/);

  // Audit id / at shapes.
  for (const bad of [null, 0, 2.5, '2']) {
    assert.match(shapes([goodHold], [place, { ...good[1], id: bad }, good[2]])[0].problem, /^id /, JSON.stringify(bad));
    assert.match(shapes([goodHold], [place, { ...good[1], at: bad }, good[2]])[0].problem, /^at /, JSON.stringify(bad));
  }

  // Duplicate ids.
  const dup = shapes([goodHold], [place, good[1], { ...good[2], id: 2 }]);
  assert.equal(dup.length, 1);
  assert.match(dup[0].problem, /repeats/);

  // A tampered `at` that would reorder the replay: id 3 dated before id 2.
  const reordered = shapes([goodHold], [place, good[1], { ...good[2], at: 150 }]);
  assert.equal(reordered.length, 1);
  assert.match(reordered[0].problem, /earlier than/);
  // Equal timestamps are fine: actions in the same second keep id order.
  assert.deepEqual(shapes([goodHold], [place, good[1], { ...good[2], at: 200 }]), []);

  // A gutted SUPERSEDED set-disclosure is caught even though the latest
  // one is well formed.
  for (const bad of ['', null, 'disclosure_allowed=yes; note=', 'note=x']) {
    const p = shapes([goodHold], [place, disc(2, 200, bad), good[2]]);
    assert.equal(p.length, 1, JSON.stringify(bad));
    assert.match(p[0].problem, /set-disclosure/);
  }
});

test('re-derivable batches carry the skip-by-default tier, never the apply tier', () => {
  const dir = outDir();
  const entries = convertD1(
    {
      version: 1,
      d1: { archive: [...baselineArchive(), tableFixture('offers', ['chain_id', 'offer_id'], [{ chain_id: 1, offer_id: 1 }])] },
    },
    dir,
  );
  const offers = entries.find((e) => e.name === 'offers');
  assert.equal(offers.tier, 're-derivable');
  assert.ok(entries.filter((e) => e.tier === 'born-off-chain').length >= 6);
});

test('an empty or baseline-incomplete d1.archive is truncated, not small', () => {
  const dir = outDir();
  assert.throws(() => convertD1({ version: 1, d1: { archive: [] } }, dir), /baseline/);
  const missingNotify = baselineArchive().filter((t) => t.name !== 'notify_state');
  assert.throws(() => convertD1({ version: 1, d1: { archive: missingNotify } }, dir), /baseline/);
});

test('duplicate table entries are rejected, not last-writer-wins', () => {
  const dir = outDir();
  const dup = [...baselineArchive(), tableFixture('telegram_links', ['wallet'], [{ wallet: '0xb' }])];
  assert.throws(() => convertD1({ version: 1, d1: { archive: dup } }, dir), /exactly once/);
});

test('a child row whose FK key is absent from the archived parent is fatal', () => {
  const dir = outDir();
  const tables = baselineArchive();
  tables
    .find((t) => t.name === 'notify_state')
    .rows.push({ wallet: '0xORPHAN', chain_id: 1, loan_id: 1 });
  tables.find((t) => t.name === 'notify_state').rowCount = 2;
  assert.throws(() => convertD1({ version: 1, d1: { archive: tables } }, dir), /inconsistent/);
});

// ── R2 key validation ─────────────────────────────────────────────────

test('accepts exactly the canonical vault shape', () => {
  assert.equal(validateR2Key(`legal-holds/${HEX64}.pdf`), `legal-holds/${HEX64}.pdf`);
});

test('rejects traversal, absolute, metacharacter, off-shape keys', () => {
  const bad = (k) => assert.throws(() => validateR2Key(k), RestoreError, k);
  bad(`../../.ssh/authorized_keys`);
  bad(`legal-holds/../${HEX64}.pdf`);
  bad(`/etc/passwd`);
  bad(`legal-holds//${HEX64}.pdf`);
  bad(`legal-holds\\${HEX64}.pdf`);
  bad(`legal-holds/$(rm -rf)'\`.pdf`);
  bad(`legal-holds/${HEX64}.exe`);
  bad(`legal-holds/2026-05/notice-42.pdf`);
  bad('');
});

// ── R2 materialization ────────────────────────────────────────────────

test('writes objects under outdir/r2 and verifies the SHA', () => {
  const dir = outDir();
  const bytes = Buffer.from('%PDF-1.4 fixture');
  const written = materializeR2({ version: 1, r2: { objects: [r2Fixture(bytes)] } }, dir);
  assert.equal(written.length, 1);
  assert.ok(written[0].local.startsWith(path.resolve(dir, 'r2') + path.sep));
  assert.deepEqual(readFileSync(written[0].local), bytes);
});

test('a SHA mismatch is fatal, and nothing is written for a bad key', () => {
  const dir = outDir();
  const obj = r2Fixture(Buffer.from('real'));
  obj.sha256 = 'f'.repeat(64);
  assert.throws(() => materializeR2({ version: 1, r2: { objects: [obj] } }, dir), RestoreError);

  const evil = r2Fixture(Buffer.from('x'), '../escape.pdf');
  assert.throws(() => materializeR2({ version: 1, r2: { objects: [evil] } }, dir), RestoreError);
  assert.ok(!existsSync(path.resolve(dir, '..', 'escape.pdf')));
});

test('content addressing: bytes whose hash differs from the KEY hex are tampering', () => {
  const dir = outDir();
  // Internally consistent (sha256 matches the bytes) but stored under
  // a DIFFERENT document's key — the exact shape a pre-backup
  // replacement produces.
  const obj = r2Fixture(Buffer.from('attacker document'), `legal-holds/${HEX64}.pdf`);
  assert.throws(() => materializeR2({ version: 1, r2: { objects: [obj] } }, dir), /content-addressed/);
});

test('missing required archive sections are fatal, not empty successes', () => {
  const dir = outDir();
  assert.throws(() => convertD1({ version: 1, d1: {}, r2: {} }, dir), /d1\.archive/);
  assert.throws(() => materializeR2({ version: 1, d1: {}, r2: {} }, dir), /r2\.objects/);
});

test('tables the backup never exports are rejected before any batch is emitted', () => {
  const dir = outDir();
  const hostile = {
    version: 1,
    d1: { archive: [tableFixture('d1_migrations', ['name'], [{ name: 'x' }])] },
  };
  assert.throws(() => convertD1(hostile, dir), /never exports/);
  assert.ok(!existsSync(path.join(dir, 'd1', 'd1_migrations.sql')));
});

test('a parent without its archived cascade child is dependency-incomplete', () => {
  const dir = outDir();
  // notify_state is ALSO baseline, so its absence trips the baseline
  // check first — either message is a correct refusal; the cascade
  // fatal stays as defense in depth should the baseline set change.
  const incomplete = {
    version: 1,
    d1: { archive: [tableFixture('user_thresholds', ['wallet', 'chain_id'], [{ wallet: '0xa', chain_id: 1 }])] },
  };
  assert.throws(() => convertD1(incomplete, dir), /baseline|notify_state/);
});

test('shQuote yields one shell argument for hostile paths', () => {
  assert.equal(shQuote(`out dir/it's`), `'out dir/it'\\''s'`);
});

// ── upload ────────────────────────────────────────────────────────────

test('uploads via argv array, restoring content-type; non-zero exit is fatal', () => {
  const calls = [];
  const okSpawn = (cmd, args) => (calls.push([cmd, args]), { status: 0 });
  uploadR2([{ key: `legal-holds/${HEX64}.pdf`, local: '/tmp/x' }], { spawn: okSpawn });
  assert.deepEqual(calls[0][0], 'wrangler');
  assert.deepEqual(calls[0][1], [
    'r2', 'object', 'put', `vaipakam-legal-vault/legal-holds/${HEX64}.pdf`,
    '--file', '/tmp/x', '--content-type', 'application/pdf', '--remote',
  ]);

  const badSpawn = () => ({ status: 1 });
  assert.throws(
    () => uploadR2([{ key: `legal-holds/${HEX64}.pdf`, local: '/tmp/x' }], { spawn: badSpawn }),
    RestoreError,
  );
});

test('legal-hold reference PAIR invariants: missing, malformed, and sha-mismatched refs', () => {
  const doc = r2Fixture(Buffer.from('%PDF doc'));
  const docHash = doc.key.slice('legal-holds/'.length, -'.pdf'.length);
  const holds = tableFixture('diag_legal_holds', ['id', 'legal_doc_ref', 'legal_doc_sha256'], [
    { id: 1, legal_doc_ref: doc.key, legal_doc_sha256: docHash },
  ]);
  // null/null is legitimate ONLY for non-`place` audit actions.
  const audit = tableFixture(
    'diag_legal_hold_audit',
    ['id', 'action', 'legal_doc_ref', 'legal_doc_sha256'],
    [{ id: 1, action: 'lift', legal_doc_ref: null, legal_doc_sha256: null }],
  );
  const ok = { d1: { archive: [holds, audit] }, r2: { objects: [doc] } };
  assert.deepEqual(invalidLegalDocRefs(ok), []);

  // …but a current HOLD with neither field, or a `place` audit row
  // with neither, recreates a hold with no authorizing evidence.
  const bareHold = tableFixture('diag_legal_holds', ['id', 'legal_doc_ref', 'legal_doc_sha256'], [
    { id: 9, legal_doc_ref: null, legal_doc_sha256: null },
  ]);
  assert.match(
    invalidLegalDocRefs({ d1: { archive: [bareHold] }, r2: { objects: [] } })[0].problem,
    /no authorizing document/,
  );
  const barePlace = tableFixture(
    'diag_legal_hold_audit',
    ['id', 'action', 'legal_doc_ref', 'legal_doc_sha256'],
    [{ id: 9, action: 'place', legal_doc_ref: null, legal_doc_sha256: null }],
  );
  assert.match(
    invalidLegalDocRefs({ d1: { archive: [barePlace] }, r2: { objects: [] } })[0].problem,
    /'place' with no authorizing document/,
  );

  // The doc-less allowance is an exact-string domain: a relabelled
  // action must not fall through it.
  for (const action of ['PLACE', 'delete', null]) {
    const relabelled = tableFixture(
      'diag_legal_hold_audit',
      ['id', 'action', 'legal_doc_ref', 'legal_doc_sha256'],
      [{ id: 9, action, legal_doc_ref: null, legal_doc_sha256: null }],
    );
    assert.match(
      invalidLegalDocRefs({ d1: { archive: [relabelled] }, r2: { objects: [] } })[0].problem,
      /domain/,
      String(action),
    );
  }

  // Domain enforcement is document-INDEPENDENT (r8): an unknown
  // action carrying a perfectly valid document pair is still an
  // impossible record — the production parser admits three strings.
  const relabelledWithDoc = tableFixture(
    'diag_legal_hold_audit',
    ['id', 'action', 'legal_doc_ref', 'legal_doc_sha256'],
    [{ id: 9, action: 'unhold', legal_doc_ref: doc.key, legal_doc_sha256: docHash }],
  );
  assert.match(
    invalidLegalDocRefs({ d1: { archive: [relabelledWithDoc] }, r2: { objects: [doc] } })[0].problem,
    /domain/,
  );

  const gone = `legal-holds/${'b'.repeat(64)}.pdf`;
  holds.rows.push(
    { id: 3, legal_doc_ref: gone, legal_doc_sha256: null },        // absent from archive
    { id: 4, legal_doc_ref: '', legal_doc_sha256: null },          // empty ref = tampering shape
    { id: 5, legal_doc_ref: doc.key, legal_doc_sha256: 'f'.repeat(64) }, // sha disagrees with key
    { id: 6, legal_doc_ref: doc.key, legal_doc_sha256: null },     // ref without its sha
    { id: 7, legal_doc_ref: null, legal_doc_sha256: docHash },     // sha without its ref
  );
  holds.rowCount = 7;
  const problems = invalidLegalDocRefs({ d1: { archive: [holds] }, r2: { objects: [doc] } });
  assert.equal(problems.length, 5);
  assert.match(problems[0].problem, /absent/);
  assert.match(problems[1].problem, /not a canonical/);
  assert.match(problems[2].problem, /disagrees/);
  assert.match(problems[3].problem, /sha is null/);
  assert.match(problems[4].problem, /ref is null/);
});

test('non-version-1 archives are rejected before any output', () => {
  const dir = outDir();
  assert.throws(() => convertD1({ version: 999, d1: { archive: baselineArchive() } }, dir), /version/);
  assert.throws(() => materializeR2({ d1: {}, r2: { objects: [] } }, dir), /version/);
});

test('content-addressed but non-PDF bytes are rejected (ingestion parity)', () => {
  const dir = outDir();
  const notPdf = r2Fixture(Buffer.from('MZ definitely-not-a-pdf'));
  assert.throws(
    () => materializeR2({ version: 1, r2: { objects: [notPdf] } }, dir),
    /PDF magic/,
  );
});

test('the parent of a child row is looked up on its whole key, each part in its own type', () => {
  const dir = outDir();
  const convert = (parent, child) => {
    const tables = baselineArchive();
    tables.find((t) => t.name === 'user_thresholds').rows = [utRow(parent)];
    tables.find((t) => t.name === 'notify_state').rows = [{ loan_id: 1, last_band: 'healthy', last_hf_milli: 0, last_sent_ts: 0, ...child }];
    return () => convertD1({ version: 1, d1: { archive: tables } }, dir);
  };
  convert({ wallet: 'a', chain_id: 12 }, { wallet: 'a', chain_id: 12 })();
  assert.throws(convert({ wallet: 'a1', chain_id: 2 }, { wallet: 'a', chain_id: 12 }), /inconsistent/);
  assert.throws(convert({ wallet: 'a', chain_id: 12 }, { wallet: 'a', chain_id: '12' }), /key column chain_id is not a whole number/);
});

test('a row over D1\'s statement limit is imported in pieces that each fit, and arrives whole (#3918)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  // ~250 KB of JSON with quotes and multi-byte characters, as a stored explanation can be.
  const explanation = JSON.stringify({ steps: Array.from({ length: 9000 }, (_, i) => `step ${i}: it's ✓ café`) });
  assert.ok(Buffer.byteLength(explanation) > 200_000);
  const table = {
    name: 'failed_tx_range',
    schema: [
      { name: 'chain_id', pk: 1 }, { name: 'kind', pk: 2 }, { name: 'from_block', pk: 3 }, { name: 'to_block', pk: 4 },
      { name: 'reason' },
    ],
    rows: [{ chain_id: 84532, kind: 'gap', from_block: 1, to_block: 2, reason: explanation }],
  };
  // The trusted primary key needs every listed column; give the rest too.
  table.schema.push(...['block_hash', 'found', 'missed', 'marked', 'replaced_at', 'recorded_at'].map((name) => ({ name })));
  for (const c of ['block_hash', 'found', 'missed', 'marked', 'replaced_at']) table.rows[0][c] = null;
  table.rows[0].recorded_at = 1;
  const { sql, imported } = tableToBatch(table);
  assert.equal(imported, 1);
  const statements = sql.split('\n').filter((l) => l && !l.startsWith('--'));
  assert.ok(statements.length > 3, 'the row was split');
  for (const st of statements) assert.ok(Buffer.byteLength(st) <= 100_000, `statement of ${Buffer.byteLength(st)} bytes`);
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE failed_tx_range (chain_id INTEGER, kind TEXT, from_block INTEGER, to_block INTEGER, reason TEXT,
    block_hash TEXT, found INTEGER, missed INTEGER, marked INTEGER, replaced_at INTEGER, recorded_at INTEGER,
    PRIMARY KEY (chain_id, kind, from_block, to_block))`);
  db.exec(sql);
  assert.equal(db.prepare('SELECT reason FROM failed_tx_range').get().reason, explanation);
});

test('text of any characters is restored whole, short or in pieces', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const short = "a'b\u0000c ✓\u0000";
  // Over the statement limit as bytes, with every kind of character.
  const long = "it's ✓ café 😀\u0000".repeat(6000);
  const table = {
    name: 'some_table',
    schema: [{ name: 'k', pk: 1 }, { name: 'v' }, { name: 'w' }],
    rows: [
      { k: short, v: short, w: '' },
      { k: '\u0000', v: long, w: long },
      // Each value fits a statement; the two together do not.
      { k: 'plain', v: 'x'.repeat(55_000), w: "it's ".repeat(9_000) },
    ],
  };
  const { sql, imported } = tableToBatch(table);
  assert.equal(imported, 3);
  for (const st of sql.split('\n')) assert.ok(Buffer.byteLength(st) <= 100_000, `statement of ${Buffer.byteLength(st)} bytes`);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE some_table (k TEXT PRIMARY KEY, v TEXT NOT NULL, w TEXT NOT NULL)');
  db.exec(sql);
  // Read as bytes: node:sqlite itself cuts text at a NUL.
  const back = db.prepare('SELECT typeof(k) AS tk, typeof(v) AS tv, hex(k) AS k, hex(v) AS v, hex(w) AS w FROM some_table ORDER BY rowid').all();
  const hex = (t) => Buffer.from(t).toString('hex').toUpperCase();
  assert.deepEqual(back.map((r) => ({ ...r })), table.rows.map((r) => ({ tk: 'text', tv: 'text', k: hex(r.k), v: hex(r.v), w: hex(r.w) })));
});

// ── Archives on the indexer's real schema (#4944 r4) ─────────────────

register('./test-helpers/worker-source-hooks.mjs', import.meta.url);
const { exportArchiveDb } = await import('../src/backup.ts');

const applyAll = (db, entries) => {
  for (const e of entries) if (e.tier === 'born-off-chain') db.exec(readFileSync(e.file, 'utf8'));
};
const user = (wallet) => ({ wallet, chain_id: 84532, warn_hf: 1.5, alert_hf: 1.2, critical_hf: 1.05, created_at: 1, updated_at: 2 });
const UPGRADE = '0161';
/** A backup the release before this one took: its schema, and no migration
 *  list, which backups did not carry. */
async function preUpgradeArchive(orders) {
  const db = migrated(MIGRATIONS.filter((m) => m < UPGRADE));
  insert(db, 'user_thresholds', user('0xaa'));
  for (const o of orders) insert(db, 'signed_offers', o);
  const { archive } = await exportArchiveDb(asD1(db));
  return { version: 1, d1: { archive } };
}
const preUpgradeRow = (over) => {
  const { public_from: _p, publication_signature: _s, min_term_days: _m, ...row } = previousOfferRow();
  // The order that release signed carried neither its successor's fields.
  const order = JSON.parse(row.order_json);
  for (const k of ['minLiquidationLtvBps', 'maxLiqDiscountBps', 'dueBy', 'takerRoot', 'listOpenAt', 'openToAllAt']) delete order[k];
  return { ...row, order_json: JSON.stringify(order), ...over };
};

test('the last backup from before the upgrade is restored: its orders set aside and counted, the rest imported (#4944 r4)', async () => {
  const h = (c) => `0x${c.repeat(64)}`;
  const archive = await preUpgradeArchive([
    preUpgradeRow({ order_hash: h('1') }),
    preUpgradeRow({ order_hash: h('2'), signature: '0x' }),
    // Stored by a release further back; as unusable, and as little a reason to stop.
    preUpgradeRow({ order_hash: h('3'), order_json: '{"offerType":"0","coSigner":"0x"}' }),
  ]);
  assert.ok(!archive.d1.archive.some((t) => t.name === 'signed_offer_withdrawals'));
  const live = migrated();
  insert(live, 'signed_offer_withdrawals', { chain_id: 84532, order_hash: h('4'), withdrawn_at: 5 });
  const entries = convertD1(archive, outDir());
  const signed = entries.find((e) => e.name === 'signed_offers');
  assert.equal(signed.rowCount, 0);
  assert.deepEqual(signed.setAside, { [OLD_FORMAT]: 3 });
  applyAll(live, entries);
  assert.equal(live.prepare('SELECT COUNT(*) AS n FROM user_thresholds').get().n, 1);
  assert.equal(live.prepare('SELECT COUNT(*) AS n FROM signed_offers').get().n, 0);
  // A withdrawal the database holds is final, and this archive cannot speak to it.
  assert.equal(live.prepare('SELECT COUNT(*) AS n FROM signed_offer_withdrawals').get().n, 1);
  // The same schema with the list a backup now states, still short of 0161.
  archive.d1.migrations = MIGRATIONS.filter((m) => m < UPGRADE);
  assert.equal(convertD1(archive, outDir()).find((e) => e.name === 'signed_offers').rowCount, 0);
});

test('a current archive cut down to look like one from before the upgrade is refused (#4944 r4)', async () => {
  const convert = (a) => convertD1(a, outDir());
  // An order in the current format.
  const row = signedOfferRow();
  for (const c of ['public_from', 'publication_signature', 'min_term_days']) delete row[c];
  const withCurrent = await preUpgradeArchive([row]);
  assert.throws(() => convert(withCurrent), /an order signed after that upgrade/);
  // One of the release between is as much a sign of a cut-down schema.
  const between = preUpgradeRow({ order_json: previousOfferRow().order_json });
  const withBetween = await preUpgradeArchive([between]);
  assert.throws(() => convert(withBetween), /an order signed after that upgrade/);
  // It says 0161 ran, or that it could not tell.
  const stated = await preUpgradeArchive([preUpgradeRow()]);
  assert.throws(() => convert({ ...stated, d1: { ...stated.d1, migrations: MIGRATIONS } }), /truncated or hostile/);
  assert.throws(() => convert({ ...stated, d1: { ...stated.d1, migrations: null } }), /truncated or hostile/);
  assert.throws(() => convert({ ...stated, d1: { ...stated.d1, migrations: ['x'] } }), /not a list of migration names/);
  // Only some of what the upgrade added.
  const db = migrated(MIGRATIONS.filter((m) => m < '0162'));
  // The nightly publishes no such archive (#4944 r5). One an older backup
  // Worker wrote is refused here.
  await assert.rejects(exportArchiveDb(asD1(db)), /omits live column\(s\) min_term_days/);
  const { archive } = await exportArchiveDb(asD1(migrated()));
  const older = archive.map((t) => (t.name === 'signed_offers' ? { ...t, schema: t.schema.filter((c) => c.name !== 'min_term_days') } : t));
  assert.throws(() => convert({ version: 1, d1: { archive: older } }), /omits live column\(s\) min_term_days/);
});

test('after any number of migrations the nightly publishes only what the restore takes, with what it held (#4944 r5)', async () => {
  const taken = [];
  for (let n = 1; n <= MIGRATIONS.length; n++) {
    const db = migrated(MIGRATIONS.slice(0, n));
    let out;
    try {
      insert(db, 'user_thresholds', user('0xaa'));
      out = await exportArchiveDb(asD1(db));
    } catch (e) {
      assert.match(e.message, /BACKUP ABORT|no such table|no column/);
      continue;
    }
    assert.equal(out.refused, null, MIGRATIONS[n - 1]);
    const entries = convertD1({ version: 1, d1: { archive: out.archive, migrations: out.migrations } }, outDir());
    assert.equal(entries.find((e) => e.name === 'user_thresholds').rowCount, 1, MIGRATIONS[n - 1]);
    taken.push(MIGRATIONS[n - 1].slice(0, 4));
  }
  // Refused only while this release's own migrations are part-way.
  assert.ok(taken.includes('0160') && taken.includes('0165'));
  assert.deepEqual(taken.filter((m) => m > '0160' && m < '0165'), []);
});

test('an archive that states its migrations is refused when a table they made is missing (#4944 r4)', async () => {
  const { archive, migrations } = await exportArchiveDb(asD1(migrated()));
  assert.deepEqual(migrations, MIGRATIONS);
  assert.ok(convertD1({ version: 1, d1: { archive, migrations } }, outDir()).length > 0);
  for (const t of ['loan_orphans', 'failed_tx', 'service_errors', 'signed_offers', 'signed_offer_withdrawals']) {
    const cut = archive.filter((x) => x.name !== t);
    assert.throws(() => convertD1({ version: 1, d1: { archive: cut, migrations } }, outDir()), /truncated or hostile|unknown/, t);
  }
  // The monthly and yearly tiers leave support tickets out by design.
  convertD1({ version: 1, d1: { archive: archive.filter((x) => x.name !== 'support_tickets'), migrations } }, outDir());
});
