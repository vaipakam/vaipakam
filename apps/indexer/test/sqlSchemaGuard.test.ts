/**
 * #1149 — static SQL-vs-schema guardrail.
 *
 * Production incident 2026-07-10: the chainIndexer's OfferModified
 * handler UPDATEd `offers.collateral_amount_max`, a column no migration
 * ever created. D1 rejected it (`no such column`), the fail-closed scan
 * refused to advance the cursor, and Base-Sepolia ingest wedged ~25.7k
 * blocks behind — silently, because the mismatch only fires when the
 * scan window actually contains an OfferModified event. No unit test
 * executed that statement against the real schema, so the bug shipped
 * and sat dormant for ten days.
 *
 * This test kills the whole class: it applies EVERY migration (in the
 * same lexicographic filename order wrangler uses) to an in-memory
 * SQLite — the live db's exact schema, since migrations are the single
 * source of truth per CLAUDE.md's D1 discipline — then extracts every
 * SQL template literal passed to `.prepare(...)` across the Worker's
 * `src/` and prepares each one. `sqlite3_prepare` resolves every table
 * and column name at prepare time WITHOUT executing, so a statement
 * naming a column the migrations never created fails right here, in
 * vitest, instead of at 06:57 UTC on the deployed Worker.
 *
 * Scope and honesty:
 *  - Literals containing `${...}` interpolation (dynamic cond-joins,
 *    IN-list placeholders, an owner-column pivot) can't be prepared
 *    verbatim and are SKIPPED — their shapes are exercised by the
 *    route tests instead. The skip count is PINNED below so a refactor
 *    that pushes statements into the skipped bucket (blinding this
 *    guard) fails loudly rather than silently shrinking coverage.
 *  - The extracted-statement floor is pinned too: if the regex ever
 *    stops matching the codebase's prepare style, the count collapses
 *    and the assertion says so, instead of green-lighting an empty run.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ACTIVE_RENTAL_SQL } from '../src/rentalRights';
import { LAST_EVENT_SET, LAST_EVENT_UPSERT_SET } from '../src/lastEvent';
import { FIGURES_BLOCK_SET, FIGURES_NOT_LATER, loanFiguresSet, type LoanFigureColumn } from '../src/loanFigures';
import { signedOfferCurrentSql, signedTakeableSql, signedTermAtSql, signedUnexpiredSql, storedTakeableSql, storedTermAtSql } from '@vaipakam/lib/offerTermSql';
import { pairCollateralSql } from '../src/pairScope';
import { signedOfferPublicSql } from '../src/signedOfferPublic';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const SRC_DIR = new URL('../src/', import.meta.url);

/** Every statement the extractor found, tagged with its source file. */
interface Extracted {
  file: string;
  sql: string;
  interpolated: boolean;
}

function loadMigratedSchema(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort(); // wrangler applies migrations in filename order
  expect(files.length).toBeGreaterThanOrEqual(33); // 0001..0033 shipped
  for (const f of files) {
    const ddl = readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8');
    try {
      db.exec(ddl);
    } catch (err) {
      throw new Error(`migration ${f} failed to apply: ${String(err)}`);
    }
  }
  return db;
}

function extractPreparedSql(): Extracted[] {
  const out: Extracted[] = [];
  const files = readdirSync(SRC_DIR).filter((f) => f.endsWith('.ts'));
  for (const f of files) {
    const text = readFileSync(new URL(f, SRC_DIR), 'utf8');
    // Every DB call in this Worker is `<env|db>.DB?.prepare(`template`)`
    // with the SQL as a backtick template literal (pinned by the count
    // floor below — a quoted-string prepare would silently escape this
    // regex, so the floor is the tripwire for style drift).
    const re = /\.prepare\(\s*`((?:[^`\\]|\\.)*)`/gs;
    for (const m of text.matchAll(re)) {
      // #3921 B2 — the shared last-event assignment is ONE constant, so it is
      // put back in before the statement is classified: a statement whose only
      // interpolation is that constant is static, and checked whole.
      const sql = m[1]
        .split('${LAST_EVENT_SET}')
        .join(LAST_EVENT_SET)
        .split('${LAST_EVENT_UPSERT_SET}')
        .join(LAST_EVENT_UPSERT_SET)
        // The one rule for a loan's figures, called with literal columns.
        .replace(/\$\{loanFiguresSet\(([^)]*)\)\}/g, (_, cols: string) =>
          loanFiguresSet(...(cols.match(/\w+/g) as LoanFigureColumn[])),
        )
        .split('${FIGURES_BLOCK_SET}')
        .join(FIGURES_BLOCK_SET)
        .split('${FIGURES_NOT_LATER}')
        .join(FIGURES_NOT_LATER)
        // The one rule for which rentals are active, likewise a constant.
        .split('${ACTIVE_RENTAL_SQL}')
        .join(ACTIVE_RENTAL_SQL)
        // #4810 — the signed book's one publication rule, called with a
        // literal table alias, is expanded the same way, so every read that
        // applies it stays checked whole against the schema.
        .replace(/\$\{signedOfferPublicSql\('(\w*)'\)\}/g, (_, alias: string) => signedOfferPublicSql(alias))
        // #4734 — the one term rule, called with literal arguments, likewise.
        .replace(/\$\{storedTermAtSql\('([\w.]*)', '([?\w]*)'\)\}/g, (_, p: string, at: string) => storedTermAtSql(p, at))
        .replace(/\$\{signedTermAtSql\('([\w.]*)', '([?\w]*)'\)\}/g, (_, p: string, at: string) => signedTermAtSql(p, at))
        // #4734 — the takeable-term rule and the current-shape rule, likewise.
        .replace(/\$\{storedTakeableSql\('([\w.]*)', '([?\w]*)'\)\}/g, (_, p: string, at: string) => storedTakeableSql(p, at))
        .replace(/\$\{signedTakeableSql\('([\w.]*)', '([?\w]*)'\)\}/g, (_, p: string, at: string) => signedTakeableSql(p, at))
        .replace(/\$\{signedUnexpiredSql\('([\w.]*)', '([?\w]*)'\)\}/g, (_, p: string, at: string) => signedUnexpiredSql(p, at))
        .replace(/\$\{signedOfferCurrentSql\('(\w+)'\)\}/g, (_, table: string) => signedOfferCurrentSql(table))
        // #4537 — the one-pair scope, likewise.
        .replace(/\$\{pairCollateralSql\('([\w.]+)'\)\}/g, (_, column: string) => pairCollateralSql(column));
      out.push({ file: f, sql, interpolated: sql.includes('${') });
    }
  }
  return out;
}

describe('SQL-vs-schema guard (#1149)', () => {
  const db = loadMigratedSchema();
  const statements = extractPreparedSql();
  const staticStatements = statements.filter((s) => !s.interpolated);
  const skipped = statements.filter((s) => s.interpolated);

  it('extractor still sees the codebase (pinned floors)', () => {
    // ~109 prepare sites existed when this guard landed. The floor is
    // set well below to absorb legitimate deletions, but a collapse to
    // near-zero means the regex no longer matches the prepare style.
    expect(staticStatements.length).toBeGreaterThanOrEqual(80);
    // The skipped (interpolated) bucket was 8 when this landed. If it
    // GROWS, someone moved statements out of the guard's reach —
    // either make the new statement static or consciously raise this
    // pin with a route test covering the dynamic shape.
    // Raised 10 → 11 for #1213: the notification-center feed route builds
    // its `WHERE` (chain/recipient + optional keyset cursor) dynamically;
    // the shape is covered by test/notificationRoutes.test.ts against the
    // real migrated schema. (Read-state is client-side, so there is no
    // mark-read UPDATE.)
    // Raised 11 → 12 for #1213 PR 2: the calendar sweep's SELECT embeds
    // its compile-time `LIMIT ${SWEEP_LIMIT}` constant; the statement's
    // shape runs against the real migrated schema in
    // test/calendarNotifications.test.ts.
    // Raised 12 → 14 for #2101 (#2190 r6): the stub heal and the loan
    // repair now build their `SET` clause from ONE shared column list
    // (`mutableLoanColumnsFromDetail`), which is the fix for review
    // extending the repair's hand-picked field set three rounds running.
    // Sharing the list is what makes the SQL dynamic — the two cannot both
    // be had — so this is the guard's own "consciously raise the pin with a
    // test covering the dynamic shape" route, not an escape. Both shapes
    // execute against the REAL migrated schema:
    // `closedLoanSideTables.test.ts` drives `reconcileAfterScan` end to
    // end, and `loanStatusProjection`'s heal lane runs in the scan suites.
    // A column named wrongly in the builder fails those, loudly.
    //
    // Raised 14 → 15 for #2213 r22 (`4015173433`): the quarantine table's
    // availability probe MOVED INTO this Worker from `@vaipakam/lib`, where
    // this extractor could not see it. The statement itself is unchanged and
    // as old as the probe — it interpolates `${QUARANTINE_TABLE}`, the single
    // constant naming the table, into a `sqlite_master` lookup. So this raise
    // records a statement entering the guard's SCOPE rather than a new
    // dynamic statement being written, which is exactly what the pin is for:
    // it noticed, and it should have. The shape runs against the real
    // migrated schema in `calendarNotifications.test.ts` and
    // `loanQuarantine.test.ts`.
    // Raised 15 → 16 for #2231 r14 (`4037027829`): the terminal quarantine
    // sweep's DELETE now names the exact ids its bounded roster returned,
    // `WHERE loan_id IN (?, ?, …)`, with one placeholder per id. It repeated
    // the roster's two-table `EXISTS` before, which meant a SECOND unbounded
    // walk of every held row on each sweep — the bound applied to what came
    // back, never to the work. Binding the ids is what makes the statement
    // dynamic; the values are still bound, never interpolated.
    //
    // The guard's own "raise the pin with a test covering the dynamic shape"
    // route, and the covering test is unusually direct: `loanQuarantine.test`
    // runs the sweep against the REAL migrated schema and asserts exactly
    // which rows go and which remain, so a mis-built `IN` list fails loudly
    // rather than silently clearing too much.
    // Raised 16 → 17 for #2382 r2: a match now MARKS the borrower offer's
    // fills unread (`markBorrowerFillsUnread`, one chunked `IN (?, ?, …)`
    // UPDATE per batch) instead of reading them inside the scan, so the
    // refresh lane — which runs after the cursor write — re-reads them. The
    // bind list is what makes it dynamic. Covered against the REAL migrated
    // schema in `offerCollateralRange.test.ts`, which asserts exactly which
    // rows it nulls and that the refresh lane then selects them.
    // Raised 17 → 19 for #2383: the activity ledger now reads the loan and
    // offer records its normalized values need (`loadActivityValueContext`)
    // through two chunked `IN (?, ?, …)` statements — one placeholder per id,
    // values bound, the same shape as the consumed-offer creator lookup. A
    // bind list is what makes them dynamic. Covered against the REAL migrated
    // schema by `activityValue.test.ts`, which runs `recordActivityEvents` end
    // to end and asserts the values those reads produce (a rental claim found
    // through the loan→offer join, an NFT claim through the loan's collateral
    // columns), so a wrong column or join fails there.
    // Raised 19 → 20 for #1566 (Codex #2545 r1): the deployment-epoch reset
    // deletes one chain's rows from EVERY table carrying `chain_id`, and the
    // table names come from the schema at run time (`sqlite_master` +
    // `pragma_table_info`), so `DELETE FROM "${t}" WHERE chain_id = ?` is
    // dynamic by construction — the spec asks for schema-aware rather than
    // a hand-kept list, and a static statement per table would be that list.
    // The value is still bound. Covered against the REAL migrated schema by
    // `deploymentEpoch.test.ts`, which seeds every chain-scoped table for two
    // chains and asserts, per table, that the redeployed chain's rows are
    // gone and the other chain's remain.
    // Raised 20 → 21 for #2197 (#2636 r2): the orphan move's archive insert
    // is guarded by the WHOLE loan row as it was read, column by column,
    // because `updated_at` is whole seconds and two writes in one second
    // share it. The column names come from the row SQLite handed back
    // (refused unless each is a plain identifier) and every value is bound.
    // Covered against the REAL migrated schema by
    // `closedLoanSideTables.test.ts`, which moves a loan end to end and
    // races a same-second write in to prove the move then changes nothing.
    // Raised 21 → 22 for #2337: the loan-status check reads the records of
    // the loans a block announces through one chunked `IN (?, ?, …)` SELECT,
    // one placeholder per loan id, values bound. Covered against the REAL
    // migrated schema by `loanLifecycleGuard.test.ts`, which records loans
    // across several calls and asserts the state each read returned.
    // Raised 22 → 25 for #3318 Codex r3: the Transfer handler's three owner
    // updates and its participant SELECT read ONE live-side predicate
    // (`liveSideSql`), so a retired receipt can neither re-point a holder nor
    // record a participant. Sharing the predicate is what makes them dynamic;
    // both shapes execute against the REAL migrated schema in
    // `test/retiredReceiptTransfer.test.ts`.
    // Raised 25 → 27 for #3205: the position-move upsert (one per loan side)
    // reads the same live-side predicate, and its side's token and holder
    // columns, so a retired receipt records no move. Values are bound.
    // Executed against the REAL migrated schema by
    // `test/positionFlowMoves.test.ts` (both sides, the replay guard and the
    // retired receipt).
    // Raised 27 → 28 for #3411 (Codex #3528 r1 P1): a reorg rebuild hands a
    // kept hybrid table's replay-maintained columns back to the replay with
    // one UPDATE per table, its column names from `reorgRebuildDecisions.json`
    // (refused unless each is a plain identifier, and held equal to the
    // restore projection by check-table-classification) and every value
    // bound. Executed against the REAL migrated schema by
    // `test/reorgGuard.test.ts` (the rebuild keeps the signed order).
    // Raised 28 → 30 for #3411 (Codex #3528 r2): the release that lists a
    // rebuilt order again once the cursor reaches its stamp (column names
    // from the same JSON, identifier-checked, values bound; executed in
    // `test/reorgGuard.test.ts`), and the signed book's `awaitingReplay`
    // count, which carries the same optional signer clause as the side
    // queries beside it (executed in `test/signedOfferRoutes.test.ts`).
    // Raised 30 → 31 for #3411 part 2: the pending lane's read carries the
    // same optional `/activity` filters (actor, loan, offer, kinds) as the
    // final feed's own query, as fixed clauses with every value bound.
    // Executed against the REAL migrated schema by `test/pendingLane.test.ts`
    // (unfiltered and filtered by loan).
    // Raised 31 → 32 for #3677 (Codex #3678 r1): the activity participant
    // write is one multi-row INSERT whose VALUES list repeats a fixed
    // `(?, ?, ?, ?)` group per row, so a page costs a few statements; every
    // value is bound. Executed against the REAL migrated schema by
    // `test/walletActivity.test.ts` (the backfill and its row budget).
    // Raised 32 → 33 for #3751: the rate-curve pass reads its interest
    // events with `kind IN (…)`, one bound placeholder per event in
    // `PAID_INTEREST_FIELDS`, so the list and the read cannot drift; every
    // value is bound. Executed against the REAL migrated schema by
    // `test/rateCurve.test.ts` (the pass, its upsert and both reads).
    // Raised 33 → 34 for #3734: the makers' Terms acceptances on one page of
    // the book are read through one chunked `IN (?, ?, …)` SELECT, one
    // placeholder per wallet, values bound. Executed against the REAL
    // migrated schema by `test/termsStanding.test.ts` (per network, and a
    // database before migration 0133).
    // Raised 34 → 35 for #4145: the lender waiting-time pass reads the signed
    // fill events with `kind IN (…)`, one bound placeholder per kind in
    // `SIGNED_FILL_KINDS`; every value is bound. Executed against the REAL
    // migrated schema by `test/lenderWait.test.ts` (the pass and the read).
    // Raised 35 → 37 for #4147: the Auto-lend book's seed reads its page and
    // a whole block with `kind IN (…)` built from `BOOK_EVENTS`, so the list
    // of events the book folds and the list the seed replays cannot drift;
    // every value is bound. Executed against the REAL migrated schema by
    // `test/autoLendBook.test.ts` (both reads, paging and the mark).
    // Raised 37 → 38: a reorg rebuild marks a kept position row for its pass
    // to start again with one UPDATE per `restart` table, its column names
    // from `reorgRebuildDecisions.json` (refused unless each is a plain
    // identifier) and every value bound. Executed against the REAL migrated
    // schema by `test/reorgGuard.test.ts`.
    // Raised 38 → 40: the two statements that claim a chain's rebuild state
    // the replay's start and end from one constant (`REPLAY_BEGINS_SQL`), so
    // they cannot differ; every value is bound. Executed against the REAL
    // migrated schema by `test/reorgGuard.test.ts`.
    expect(skipped.length).toBeLessThanOrEqual(40);
  });

  it('every static SQL statement prepares against the migrated schema', () => {
    const failures: string[] = [];
    for (const s of staticStatements) {
      try {
        // prepare() resolves all table/column names without executing.
        db.prepare(s.sql);
      } catch (err) {
        failures.push(
          `${s.file}: ${String(err)}\n  SQL: ${s.sql.replace(/\s+/g, ' ').slice(0, 200)}`,
        );
      }
    }
    expect(failures, failures.join('\n\n')).toEqual([]);
  });

  it('regression pin: the collateral range columns exist AND every full offer write carries them (#1149 → #2382)', () => {
    // #1149: a collateral-max write shipped with no column behind it. #2382
    // added the column (migration 0054) — this pin used to assert its
    // ABSENCE and said to flip it "alongside the create/refresh writes,
    // never by re-adding the column to one UPDATE alone". Both halves are
    // asserted now: the schema has the columns, and the create INSERT, the
    // detail-refresh UPDATE and the OfferModified UPDATE all write the
    // ceiling, so no write path is left serving a stale range.
    const cols = db
      .prepare(`SELECT name FROM pragma_table_info('offers')`)
      .all() as { name: string }[];
    const names = cols.map((c) => c.name);
    expect(names).toContain('collateral_amount');
    expect(names).toContain('collateral_amount_max');
    expect(names).toContain('collateral_amount_filled');

    const src = readFileSync(new URL('../src/chainIndexer.ts', import.meta.url), 'utf8');
    const createInsert = src.slice(src.indexOf('`INSERT OR IGNORE INTO offers\n          (chain_id, offer_id, status, creator, offer_type,'));
    expect(createInsert.slice(0, 1200)).toContain('collateral_amount_max, collateral_amount_filled');
    const refresh = src.slice(src.indexOf('async function refreshOfferDetails('));
    expect(refresh.slice(0, 7200)).toContain('collateral_amount_max = ?, collateral_amount_filled = ?');
    const modified = src.slice(src.indexOf('// OfferModified — full post-image.'));
    expect(modified.slice(0, 1500)).toContain('collateral_amount_max = ?');
  });
});
