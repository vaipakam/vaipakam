/**
 * #2197 — withdrawing a `loans` row the chain has no loan for.
 *
 * ONE owner for the move, because two lanes prove a row is an orphan: the
 * reconciliation pass, which existence-checks the live rows (`active`,
 * `fallback_pending`), and the settlement heal, which reads every
 * terminal-unsettled row (`repaid`, `defaulted`, `liquidated`,
 * `internal_matched`) at the settled head anyway. Both find the same thing —
 * `getLoanDetails` answering the zero struct (id 0) at a settled block — and
 * both must make the same move, so the move lives here and neither carries
 * its own copy.
 *
 * WHAT MOVES. Everything the platform publishes about the loan: the `loans`
 * row, its ledger entries (`activity_events`), its participation history
 * (`loan_participants`) and its inbox notifications — each archived whole
 * into `loan_orphans` and deleted, so no surface (the loan pages, a wallet's
 * history and Activity filter, the bell) goes on presenting a position the
 * chain never had (#2636 r2). Its side tables are cleared too; they are
 * commitments to act, not records, and are not kept. Its rental row
 * (`rental_rights`, #3882) is archived and deleted like the related rows, so
 * the public rental reads stop naming a renter for it. Migration 0065 says
 * how an operator puts a move back.
 *
 * ONE TRANSACTION, ONE COMPARE-AND-SET. The move is a single D1 batch. Its
 * first statement archives the loan row only if the row still equals, column
 * for column, the copy read below, and stamps the archive row with a fresh
 * `move_id`; every later statement acts only if THAT archive row exists. So a
 * writer that changed anything about the loan row between the read and the
 * batch leaves the whole move a no-op: nothing archived, nothing deleted.
 * Whole-row equality rather than `updated_at` (#2636 r2): writers stamp whole
 * seconds, so two writes in one second share a stamp. A related row is
 * kept by the same check (#2636 r3): the archive insert also requires each
 * related table to hold exactly the rows that were read for the loan, by
 * rowid, so one that arrives in between aborts the move too, and the next lap
 * reads it and tries again. Those rows are written once and never edited, so
 * the same set is the same content.
 *
 * DEDUPE STATE GOES TOO, unkept. `notify_state`, `pre_grace_notify_state` and
 * `period_reminder_sent`
 * remember which alert a wallet last got for a position. A reorganised-away
 * loan's id can be issued again to a real loan, which would otherwise inherit
 * the phantom's alert history and miss its first warning (#2636 r3).
 *
 * THE OPERATOR'S RECORD IS `loan_orphans` ITSELF (#2636 r4). Every entry
 * stays unreviewed (`reviewed_at` NULL) until a person marks it reviewed, and
 * the stale report names the unreviewed ones on every pass
 * (`loanOrphanReport.ts`, folded into that
 * report's one batch). The table is archived and restored, so the finding
 * survives a restore with it. The id's reconciliation quarantine marker is
 * RELEASED after a landed move rather than kept: that marker withholds
 * reminders from whatever loan bears the id, and once the published row is
 * gone the only loan it could withhold them from is a real one issued the
 * same id later.
 *
 * EVERY TABLE THAT NAMES A LOAN IS DECIDED HERE (#4944 r6). `LOAN_TABLES`
 * gives each one a verdict: archived with the loan, cleared with it, or kept,
 * with the reason. `test/loanOrphanTables.test.ts` reads the migrated schema
 * and fails for a table that names a loan and has no verdict, and seeds every
 * one to check the move does what its verdict says. Without that, a table
 * added later (the grace-period sale order was one) stayed behind, and a real
 * loan issued the same id was shown with the phantom's rows.
 *
 * ONLY WHAT HOLDS ROWS IS DELETED. Every statement in a batch is a D1 query
 * and a tick has 50, so the first read also says which cleared tables hold a
 * row for the loan, and the move deletes from those only. The archive insert
 * requires the others to be still empty, so a row that arrives in between
 * aborts the move like any other change.
 *
 * Every statement but the archive insert is a literal, so the #1149
 * SQL-vs-schema guard checks it against the migrated schema. The archive
 * insert's guard is built from the loan row's own column names (refused
 * unless each is a plain identifier) and is exercised against the real
 * schema in `test/closedLoanSideTables.test.ts`.
 */

import { affords, plus, type Cost, type TickBudget } from './subrequestBudget';
import { discloseQuarantineReleases, quarantineReleaseStatement } from './loanQuarantine';
import { redactedError } from '@vaipakam/lib/errorDescription';
import type { LoanOrphanRelatedTable } from '@vaipakam/lib/loanOrphanRelated';

/** Why a table that names a loan is treated as it is when the loan is
 *  withdrawn. A `Record` over the names, so the lists below and this one
 *  cannot name different tables. */
export const LOAN_TABLES = {
  loans: { verdict: 'archived', why: 'the row itself' },
  activity_events: { verdict: 'archived', why: 'its ledger entries' },
  loan_participants: { verdict: 'archived', why: 'its participation history' },
  notifications: { verdict: 'archived', why: 'its inbox notices' },
  rental_rights: { verdict: 'archived', why: 'its rental row' },
  prepay_listings: { verdict: 'cleared', why: 'a live listing of its collateral' },
  swap_to_repay_intents: { verdict: 'cleared', why: 'a live order on its collateral' },
  grace_sale_orders: { verdict: 'cleared', why: 'a live sale order on its collateral' },
  grace_sale_relay: { verdict: 'cleared', why: 'what the order relay was told about that order' },
  collateral_legs: { verdict: 'cleared', why: 'its collateral as last read from the chain' },
  collateral_leg_reads: { verdict: 'cleared', why: 'when that collateral was read' },
  basket_leg_stamps: { verdict: 'cleared', why: 'the tier and line of each collateral leg at opening' },
  position_side_moves: { verdict: 'cleared', why: 'when each of its position tokens last moved' },
  loan_principal_at_match: { verdict: 'cleared', why: 'its principal at a match' },
  loan_lifecycle_state: { verdict: 'cleared', why: 'the status the lifecycle check last saw' },
  notify_state: { verdict: 'cleared', why: 'which alert a wallet last got for it' },
  pre_grace_notify_state: { verdict: 'cleared', why: 'which reminder a wallet last got for it' },
  period_reminder_sent: { verdict: 'cleared', why: 'which interest period a reminder was last sent for' },
  loan_reconcile_quarantine: { verdict: 'cleared', why: 'its reconciliation marker, released after the move lands' },
  loan_orphans: { verdict: 'kept', why: 'the operator’s record of the move' },
  pending_activity_events: { verdict: 'kept', why: 'rewritten whole from the unsettled blocks on every pass' },
  prepay_listing_match_breadcrumbs: { verdict: 'kept', why: 'an analytics record of a transaction, keyed by its hash and read by no page' },
  loan_lifecycle_violation: { verdict: 'kept', why: 'the operator’s record of an announcement that broke the diagram' },
  failed_tx: { verdict: 'kept', why: 'the record of a failed transaction, keyed by its hash' },
  diag_errors: { verdict: 'kept', why: 'an error report from an app, as it was sent' },
  safety_step_queue: { verdict: 'kept', why: 'a step a wallet signed; the chain accepts or refuses it' },
} as const satisfies Record<string, { verdict: 'archived' | 'cleared' | 'kept'; why: string }>;

/** The tables the move's own batch clears: every cleared one but the
 *  quarantine marker, whose release has its own path. */
type ClearedInMove = Exclude<
  { [T in keyof typeof LOAN_TABLES]: (typeof LOAN_TABLES)[T]['verdict'] extends 'cleared' ? T : never }[keyof typeof LOAN_TABLES],
  'loan_reconcile_quarantine'
>;

/** What a move costs when it starts: its five reads, ten statements in the
 *  move and the marker release after it, all of them D1. Ten covers a loan
 *  with rows in every archived table and four cleared ones; a move that needs
 *  more asks again before it writes (`canAfford`). */
export const ORPHAN_MOVE_COST: Cost = { external: 0, d1Queries: 5 + 10 + 1 };

/** Whether `cost` fits, with what the caller must still do after the move. */
export type OrphanMoveAffords = (cost: Cost) => boolean;

/**
 * The one budget rule every lane that withdraws an orphan applies (#2636 r4):
 * the move's cost, and still what the caller must do after it (`reserve`).
 * Asked with `ORPHAN_MOVE_COST` before a move starts, and by the move itself
 * with the exact cost of its writes once it has read what there is to clear.
 */
export function orphanMoveAffords(budget: TickBudget, reserve: Cost): OrphanMoveAffords {
  return (cost) => affords(budget, plus(cost, reserve));
}

/** A column name SQLite handed back, accepted only as a plain identifier. */
const PLAIN_IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/**
 * Move `loanId` on `chainId` out of publication into `loan_orphans`, if its
 * row still carries status `from`. Returns whether the move landed: false
 * when the row is gone, no longer `from`, it or any row about it changed in
 * between (the whole batch is then a no-op), or its writes do not fit the
 * tick (nothing is written). The caller's next lap decides again.
 *
 * The caller must already have PROVEN the loan nonexistent at
 * `observedBlock` (a successful read answering the zero struct at a settled
 * block). A read that failed proves nothing and must never reach here.
 */
export async function withdrawOrphanLoan(
  db: D1Database,
  chainId: number,
  /** The Diamond the existence read was made against. */
  diamond: string,
  loanId: number,
  from: string,
  /** The settled block the existence read was pinned to: the evidence. */
  observedBlock: bigint,
  /** Wall clock of the move, seconds. When the platform acted. */
  nowSec: number,
  canAfford: OrphanMoveAffords = () => true,
): Promise<boolean> {
  // What is kept, read first because D1 cannot serialise a whole row inside
  // a statement without naming every column. One batch, so one snapshot;
  // related rows in rowid order, the order the check below compares in.
  const [loanRes, activityRes, participantRes, notificationRes, rentalRes] = await db.batch([
    // `holds_*` says which cleared tables have a row for the loan.
    db
      .prepare(
        `SELECT l.*,
           EXISTS (SELECT 1 FROM prepay_listings t WHERE t.chain_id = l.chain_id AND t.loan_id = l.loan_id) AS holds_prepay_listings,
           EXISTS (SELECT 1 FROM swap_to_repay_intents t WHERE t.chain_id = l.chain_id AND t.loan_id = l.loan_id) AS holds_swap_to_repay_intents,
           EXISTS (SELECT 1 FROM grace_sale_orders t WHERE t.chain_id = l.chain_id AND t.loan_id = l.loan_id) AS holds_grace_sale_orders,
           EXISTS (SELECT 1 FROM grace_sale_relay t WHERE t.chain_id = l.chain_id AND t.loan_id = l.loan_id) AS holds_grace_sale_relay,
           EXISTS (SELECT 1 FROM collateral_legs t WHERE t.chain_id = l.chain_id AND t.holder_kind = 'loan' AND t.holder_id = l.loan_id) AS holds_collateral_legs,
           EXISTS (SELECT 1 FROM collateral_leg_reads t WHERE t.chain_id = l.chain_id AND t.holder_kind = 'loan' AND t.holder_id = l.loan_id) AS holds_collateral_leg_reads,
           EXISTS (SELECT 1 FROM basket_leg_stamps t WHERE t.chain_id = l.chain_id AND t.loan_id = l.loan_id) AS holds_basket_leg_stamps,
           EXISTS (SELECT 1 FROM position_side_moves t WHERE t.chain_id = l.chain_id AND t.loan_id = l.loan_id) AS holds_position_side_moves,
           EXISTS (SELECT 1 FROM loan_principal_at_match t WHERE t.chain_id = l.chain_id AND t.loan_id = l.loan_id) AS holds_loan_principal_at_match,
           EXISTS (SELECT 1 FROM loan_lifecycle_state t WHERE t.chain_id = l.chain_id AND t.loan_id = l.loan_id) AS holds_loan_lifecycle_state,
           EXISTS (SELECT 1 FROM notify_state t WHERE t.chain_id = l.chain_id AND t.loan_id = l.loan_id) AS holds_notify_state,
           EXISTS (SELECT 1 FROM pre_grace_notify_state t WHERE t.chain_id = l.chain_id AND t.loan_id = l.loan_id) AS holds_pre_grace_notify_state,
           EXISTS (SELECT 1 FROM period_reminder_sent t WHERE t.chain_id = l.chain_id AND t.loan_id = l.loan_id) AS holds_period_reminder_sent
           FROM loans l WHERE l.chain_id = ? AND l.loan_id = ? AND l.status = ?`,
      )
      .bind(chainId, loanId, from),
    db
      .prepare(`SELECT rowid AS orphan_rowid, * FROM activity_events WHERE chain_id = ? AND loan_id = ? ORDER BY rowid`)
      .bind(chainId, loanId),
    db
      .prepare(`SELECT rowid AS orphan_rowid, * FROM loan_participants WHERE chain_id = ? AND loan_id = ? ORDER BY rowid`)
      .bind(chainId, loanId),
    db
      .prepare(`SELECT rowid AS orphan_rowid, * FROM notifications WHERE chain_id = ? AND loan_id = ? ORDER BY rowid`)
      .bind(chainId, loanId),
    db
      .prepare(`SELECT rowid AS orphan_rowid, * FROM rental_rights WHERE chain_id = ? AND loan_id = ? ORDER BY rowid`)
      .bind(chainId, loanId),
  ]);
  const read = (loanRes?.results?.[0] ?? null) as Record<string, unknown> | null;
  if (!read) return false;
  const row = Object.fromEntries(Object.entries(read).filter(([c]) => !c.startsWith('holds_')));
  const columns = Object.keys(row);
  if (columns.length === 0 || !columns.every((c) => PLAIN_IDENTIFIER.test(c))) {
    throw new Error(`loan ${loanId} on chain ${chainId}: unexpected column names; orphan move refused`);
  }
  const related = {
    activity_events: (activityRes?.results ?? []) as Array<{ orphan_rowid: number }>,
    loan_participants: (participantRes?.results ?? []) as Array<{ orphan_rowid: number }>,
    notifications: (notificationRes?.results ?? []) as Array<{ orphan_rowid: number }>,
    rental_rights: (rentalRes?.results ?? []) as Array<{ orphan_rowid: number; block_number: number; log_index: number }>,
    // Exactly the shared list (a missing or extra table fails the typecheck):
    // the restore accepts these and no others.
  } satisfies Record<LoanOrphanRelatedTable, unknown[]>;
  const rowids = (rows: Array<{ orphan_rowid: number }>) => JSON.stringify(rows.map((r) => r.orphan_rowid));
  // The rental row is the one related row a later write can EDIT in place
  // (a later update replaces it, keeping its rowid), and only ever with a
  // later (block, log index); so rowid with those two identifies its content.
  const rentalVersions = JSON.stringify(
    related.rental_rights.map((r) => [r.orphan_rowid, r.block_number, r.log_index]),
  );
  const moveId = crypto.randomUUID();
  // The deletes, each acting only if this move's archive row exists.
  const clears = {
    prepay_listings: db
      .prepare(
        `DELETE FROM prepay_listings WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    swap_to_repay_intents: db
      .prepare(
        `DELETE FROM swap_to_repay_intents WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    grace_sale_orders: db
      .prepare(
        `DELETE FROM grace_sale_orders WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    grace_sale_relay: db
      .prepare(
        `DELETE FROM grace_sale_relay WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    collateral_legs: db
      .prepare(
        `DELETE FROM collateral_legs WHERE chain_id = ? AND holder_kind = 'loan' AND holder_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    collateral_leg_reads: db
      .prepare(
        `DELETE FROM collateral_leg_reads WHERE chain_id = ? AND holder_kind = 'loan' AND holder_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    basket_leg_stamps: db
      .prepare(
        `DELETE FROM basket_leg_stamps WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    position_side_moves: db
      .prepare(
        `DELETE FROM position_side_moves WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    loan_principal_at_match: db
      .prepare(
        `DELETE FROM loan_principal_at_match WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    loan_lifecycle_state: db
      .prepare(
        `DELETE FROM loan_lifecycle_state WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    notify_state: db
      .prepare(
        `DELETE FROM notify_state WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    pre_grace_notify_state: db
      .prepare(
        `DELETE FROM pre_grace_notify_state WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    period_reminder_sent: db
      .prepare(
        `DELETE FROM period_reminder_sent WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
  } satisfies Record<ClearedInMove, D1PreparedStatement>;
  const relatedDeletes = {
    activity_events: db
      .prepare(
        `DELETE FROM activity_events WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    loan_participants: db
      .prepare(
        `DELETE FROM loan_participants WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    notifications: db
      .prepare(
        `DELETE FROM notifications WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
    rental_rights: db
      .prepare(
        `DELETE FROM rental_rights WHERE chain_id = ? AND loan_id = ?
            AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
      ),
  } satisfies Record<LoanOrphanRelatedTable, D1PreparedStatement>;
  const cleared = Object.keys(clears) as ClearedInMove[];
  const empty = cleared.filter((t) => !read[`holds_${t}`]);
  const deletes = [
    ...cleared.filter((t) => !empty.includes(t)).map((t) => clears[t]),
    // An archived table the read found empty is still empty when the archive
    // row lands (its guard compares the rowids), so there is nothing to delete.
    ...(Object.keys(relatedDeletes) as LoanOrphanRelatedTable[])
      .filter((t) => related[t].length > 0)
      .map((t) => relatedDeletes[t]),
    db.prepare(
      `DELETE FROM loans WHERE chain_id = ? AND loan_id = ?
          AND EXISTS (SELECT 1 FROM loan_orphans WHERE move_id = ?)`,
    ),
  ].map((s) => s.bind(chainId, loanId, moveId));
  // The archive insert, the deletes, and the marker release after them.
  if (!canAfford({ external: 0, d1Queries: 1 + deletes.length + 1 })) return false;

  // `IS`, not `=`, so a NULL column compares equal to a NULL it was read as.
  const sameRow = columns.map((c) => `"${c}" IS ?`).join(' AND ');
  // `?2` is the chain and `?4` the loan, as the archive row names them.
  const stillEmpty = empty
    .map((t) =>
      t === 'collateral_legs' || t === 'collateral_leg_reads'
        ? `NOT EXISTS (SELECT 1 FROM ${t} WHERE chain_id = ?2 AND holder_kind = 'loan' AND holder_id = ?4)`
        : `NOT EXISTS (SELECT 1 FROM ${t} WHERE chain_id = ?2 AND loan_id = ?4)`,
    )
    .join(' AND ');
  // The archive row, and the gate for everything after it: the loan row is
  // unchanged, each related table holds exactly the rows that were read, and
  // each cleared table the read found empty still is. `json(?)` normalises
  // the bound list the way `json_group_array` writes.
  const archive = db
    .prepare(
      `INSERT INTO loan_orphans
         (move_id, chain_id, diamond, loan_id, from_status, observed_block, withdrawn_at, row_json, related_json)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
        WHERE (SELECT json_group_array(r) FROM (SELECT rowid AS r FROM activity_events
                WHERE chain_id = ?2 AND loan_id = ?4 ORDER BY rowid)) = json(?10)
          AND (SELECT json_group_array(r) FROM (SELECT rowid AS r FROM loan_participants
                WHERE chain_id = ?2 AND loan_id = ?4 ORDER BY rowid)) = json(?11)
          AND (SELECT json_group_array(r) FROM (SELECT rowid AS r FROM notifications
                WHERE chain_id = ?2 AND loan_id = ?4 ORDER BY rowid)) = json(?12)
          AND (SELECT json_group_array(json_array(r, b, l)) FROM (SELECT rowid AS r, block_number AS b,
                log_index AS l FROM rental_rights WHERE chain_id = ?2 AND loan_id = ?4 ORDER BY rowid)) = json(?13)
          ${stillEmpty === '' ? '' : `AND (${stillEmpty})`}
          AND EXISTS (SELECT 1 FROM loans WHERE ${sameRow})`,
    )
    .bind(
      moveId,
      chainId,
      diamond.toLowerCase(),
      loanId,
      from,
      Number(observedBlock),
      nowSec,
      JSON.stringify(row),
      JSON.stringify(related),
      rowids(related.activity_events),
      rowids(related.loan_participants),
      rowids(related.notifications),
      rentalVersions,
      ...columns.map((c) => row[c] as never),
    );
  const results = await db.batch([archive, ...deletes]);
  // The last statement is the `loans` delete: it changed a row only if the
  // archive landed.
  const moved = (results[results.length - 1]?.meta?.changes ?? 0) > 0;
  if (moved) {
    // After the move, in its own batch: the release is the one path every
    // per-loan marker delete takes (`quarantineReleaseStatement`), and it
    // carries no move guard. Run only once the move has landed. If it fails,
    // the marker lingers on an id with no row, which the stale report names
    // ("no stored loan row") for a person to clear.
    try {
      const released = await db.batch([quarantineReleaseStatement(db, chainId, loanId)]);
      discloseQuarantineReleases(chainId, released, nowSec, 'examined');
    } catch (err) {
      console.warn(
        `[loanOrphans] chain ${chainId}: loan ${loanId} was withdrawn but its ` +
          `quarantine marker could not be released; the stale report will name it`,
        redactedError(err),
      );
    }
  }
  return moved;
}

