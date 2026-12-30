/**
 * What an open loan's row says it is worth now: its principal, its collateral,
 * when its term began, how long it runs and up to when its interest periods are
 * closed.
 *
 * ONE LIST, ONE READ. Several steps change the size of a loan and leave it
 * open. Some of their events state a figure after the step, some only what
 * moved, and one states the days a rental has left where another loan states
 * its principal. So the row never takes a figure from these events: each event
 * of {@link LIVE_LOAN_FIGURE_EVENTS} is answered by the loan's own record, read
 * at the END of the event's block, and all five figures are written as they
 * stand there. A re-scan of the block reads and writes the same. Where the node
 * can't answer for that block, the loan's newest record is taken instead.
 *
 * Not here, because their own handlers write the figures: the steps whose event
 * states the new total in the row's own terms (an addition of collateral, a
 * swap of it), new terms, a handover, an internal match, and a basket loan's
 * reduction (its collateral is in its legs, `collateralLegs.ts`).
 *
 * The figures a loan OPENED with (`init_*`) are never touched by any of this.
 */
import { redactedError } from '@vaipakam/lib/errorDescription';
import type { Address, PublicClient } from 'viem';
import { DIAMOND_LOAN_DETAILS_ABI } from './diamondAbi';
import type { Env } from './env';
import { LAST_EVENT_SET, UNKNOWN_POSITION, lastEventBinds, readPosition } from './lastEvent';
import { LOAN_STATUS } from './loanLifecycleGuard';
import { affords, type Cost, type TickBudget } from './subrequestBudget';
import { MAX_FAILED_ROWS } from './workRotation';

/** Every event that changes an open loan's size and is answered by the read.
 *  `scripts/check-event-coverage.mjs` counts these names as handled. */
export const LIVE_LOAN_FIGURE_EVENTS = [
  'PartialRepaid',
  'SwapToRepayPartialExecuted',
  'LoanPartiallyLiquidated',
  'PeriodicInterestAutoLiquidated',
  'PartialCollateralWithdrawn',
  'CollateralConsolidated',
] as const;

const NAMES: ReadonlySet<string> = new Set(LIVE_LOAN_FIGURE_EVENTS);

/** Whether this event changes an open loan's size. The lender's own side moves
 *  between vaults without touching the loan. */
export function changesLiveLoanFigures(eventName: string, args: Record<string, unknown>): boolean {
  return NAMES.has(eventName) && !(eventName === 'CollateralConsolidated' && args.isLenderSide === true);
}

interface LoanFigures {
  principal: bigint;
  collateralAmount: bigint;
  startTime: bigint;
  durationDays: bigint;
  /** The contract's own stored figure. Events announce the period's end with
   *  paused time counted in, which every reader of the column adds itself. */
  lastPeriodicInterestSettledAt: bigint;
  status: number;
}

type Reader = Pick<PublicClient, 'readContract'>;

async function readFigures(client: Reader, diamond: Address, loanId: number, block?: bigint): Promise<LoanFigures> {
  return (await client.readContract({
    address: diamond,
    abi: DIAMOND_LOAN_DETAILS_ABI,
    functionName: 'getLoanDetails',
    args: [BigInt(loanId)],
    blockNumber: block,
  })) as unknown as LoanFigures;
}

const figureBinds = (f: LoanFigures) =>
  [f.principal.toString(), f.collateralAmount.toString(), Number(f.startTime), Number(f.durationDays)] as const;

const isOpen = (f: LoanFigures) =>
  Number(f.status) === LOAN_STATUS.Active || Number(f.status) === LOAN_STATUS.FallbackPending;

/**
 * Write the loan's figures as they stand at the end of `block`. Returns
 * whether a row was written.
 *
 * A node that keeps no state for an older block must not hold the whole
 * network's index, so a failed read is asked again without a block. That
 * record is as new or newer, which is what the row is to say; its block can't
 * be named, so the row says unknown. When the loan has closed since, the
 * newest record states no open loan's figures: the row stays, and the closing
 * event writes its status. The closed periods only move forward: a step read
 * again never takes them back behind a newer row. Only when neither read answers does this THROW, so
 * the scan stops before its cursor moves and reads the block again.
 */
export async function writeLiveLoanFigures(
  client: Reader,
  diamond: Address,
  env: Pick<Env, 'DB'>,
  chainId: number,
  loanId: number,
  block: bigint,
  now: number,
): Promise<boolean> {
  let figures: LoanFigures;
  let at = readPosition(block);
  let newest = false;
  try {
    figures = await readFigures(client, diamond, loanId, block);
  } catch (err) {
    console.warn(
      `[liveLoanFigures] loan ${loanId} on chain ${chainId} could not be read at block ${block}; reading its newest record`,
      redactedError(err),
    );
    figures = await readFigures(client, diamond, loanId);
    if (!isOpen(figures)) return false;
    at = UNKNOWN_POSITION;
    newest = true;
  }
  const written = await env.DB.prepare(
    `UPDATE loans
       SET principal = ?, collateral_amount = ?, start_time = ?, duration_days = ?,
           last_period_settled_at = CASE
             WHEN last_event_block IS NULL OR last_event_block <= COALESCE(?, last_event_block) THEN ?
             ELSE last_period_settled_at END,
           updated_at = ?, ${LAST_EVENT_SET}
     WHERE chain_id = ? AND loan_id = ?`,
  )
    .bind(...figureBinds(figures), newest ? null : Number(block), Number(figures.lastPeriodicInterestSettledAt), now, ...lastEventBinds(at), chainId, loanId)
    .run();
  return (written.meta?.changes ?? 0) > 0;
}

// ─── The rows written before this rule ─────────────────────────────────────

/** The last loan the re-read has done, and when it last got on. */
export const FIGURE_REREAD_KIND = 'loan_figure_reread';
/** Present once every such loan has been read: the re-read runs once. */
export const FIGURE_REREAD_DONE_KIND = 'loan_figure_reread_done';
/** `last_block` of the first mark, before any loan was read. */
const NOT_STARTED = -1;
/** How long after its first mark the re-read begins, so the first passes after
 *  a release keep their budget for the scan and the other catch-up work. */
export const FIGURE_REREAD_WAIT_SEC = 3_600;
/** Loans read in one pass. */
export const FIGURE_REREAD_BATCH = 3;
/** A loan that could not be read for this long is left as it is, by name in
 *  the log, so one unreadable loan never holds the rest. */
export const FIGURE_REREAD_GIVE_UP_SEC = 86_400;

const MARK_COST: Cost = { external: 0, d1Queries: 2 };
const SELECT_COST: Cost = { external: 0, d1Queries: 2 };
const ROW_COST: Cost = { external: 1, d1Queries: 2 };

async function saveMark(db: Env['DB'], chainId: number, kind: string, value: number, now: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(chain_id, kind) DO UPDATE SET last_block = excluded.last_block, updated_at = excluded.updated_at`,
    )
    .bind(chainId, kind, value, now)
    .run();
}

/**
 * Read again, once, the loans an event of the list touched before the row was
 * written by the rule above. A few loans a pass, in loan order, on a settled
 * block, each at most one read: an open loan at `atBlock`, a closed one at the
 * block before it closed, which is what its row last said of it while open. A
 * closed loan the chain no longer shows open there is left as it is.
 *
 * It writes only what differs, and does not move the row's last event: no event
 * changed the loan here. Returns how many rows changed.
 */
export async function rereadLoanFigures(
  client: Reader,
  diamond: Address,
  chainId: number,
  env: Pick<Env, 'DB'>,
  budget: TickBudget,
  atBlock: bigint,
  now: number = Math.floor(Date.now() / 1000),
): Promise<number> {
  if (!affords(budget, MARK_COST)) return 0;
  const marks =
    (
      await env.DB.prepare('SELECT kind, last_block, updated_at FROM indexer_cursor WHERE chain_id = ? AND kind IN (?, ?)')
        .bind(chainId, FIGURE_REREAD_KIND, FIGURE_REREAD_DONE_KIND)
        .all<{ kind: string; last_block: number; updated_at: number }>()
    ).results ?? [];
  if (marks.some((m) => m.kind === FIGURE_REREAD_DONE_KIND)) return 0;
  const mark = marks.find((m) => m.kind === FIGURE_REREAD_KIND);
  if (!mark) {
    await saveMark(env.DB, chainId, FIGURE_REREAD_KIND, NOT_STARTED, now);
    return 0;
  }
  if (mark.last_block === NOT_STARTED && now - mark.updated_at < FIGURE_REREAD_WAIT_SEC) return 0;
  if (!affords(budget, SELECT_COST)) return 0;
  // The wait is not time spent failing on a loan.
  let progressAt = mark.last_block === NOT_STARTED ? now : mark.updated_at;
  const rows =
    (
      await env.DB.prepare(
        `SELECT l.loan_id, l.status, l.terminal_block
           FROM loans l
          WHERE l.chain_id = ? AND l.loan_id > ? AND l.loan_id IN (
                SELECT loan_id FROM activity_events
                 WHERE chain_id = ? AND kind IN (?, ?, ?, ?, ?, ?))
          ORDER BY l.loan_id
          LIMIT ?`,
      )
        .bind(chainId, mark.last_block, chainId, ...LIVE_LOAN_FIGURE_EVENTS, FIGURE_REREAD_BATCH)
        .all<{ loan_id: number; status: string; terminal_block: number | null }>()
    ).results ?? [];
  if (rows.length === 0) {
    await saveMark(env.DB, chainId, FIGURE_REREAD_DONE_KIND, Number(atBlock), now);
    return 0;
  }
  let changed = 0;
  let failed = 0;
  for (const row of rows) {
    if (failed >= MAX_FAILED_ROWS || !affords(budget, ROW_COST)) break;
    try {
      if (await rereadOne(client, diamond, chainId, env, row, atBlock, now)) changed++;
    } catch (err) {
      if (now - progressAt < FIGURE_REREAD_GIVE_UP_SEC) {
        console.warn(`[liveLoanFigures] loan ${row.loan_id} not read on chain ${chainId}; tried again next pass`, redactedError(err));
        // The first failure of a run that has not moved yet starts its clock.
        if (mark.last_block === NOT_STARTED && row === rows[0]) await saveMark(env.DB, chainId, FIGURE_REREAD_KIND, 0, now);
        break;
      }
      failed++;
      console.error(`[liveLoanFigures] loan ${row.loan_id} on chain ${chainId} could not be read; its row is left as it is`, redactedError(err));
    }
    progressAt = now;
    await saveMark(env.DB, chainId, FIGURE_REREAD_KIND, row.loan_id, now);
  }
  return changed;
}

async function rereadOne(
  client: Reader,
  diamond: Address,
  chainId: number,
  env: Pick<Env, 'DB'>,
  row: { loan_id: number; status: string; terminal_block: number | null },
  atBlock: bigint,
  now: number,
): Promise<boolean> {
  const open = row.status === 'active';
  if (!open && !row.terminal_block) return false;
  const figures = await readFigures(client, diamond, row.loan_id, open ? atBlock : BigInt(row.terminal_block!) - 1n);
  // Only what the chain shows of the loan while it was open: a closed row whose
  // recorded closing block is late (a repaired one) is not given closed figures.
  if (!isOpen(figures)) return false;
  const written = await env.DB.prepare(
    `UPDATE loans /* last-event: unchanged — the loan's own record read again, no event changed it here */
       SET principal = ?, collateral_amount = ?, start_time = ?, duration_days = ?, updated_at = ?
     WHERE chain_id = ? AND loan_id = ? AND status = ?
       AND (principal <> ? OR collateral_amount <> ? OR start_time IS NOT ? OR duration_days IS NOT ?)`,
  )
    .bind(...figureBinds(figures), now, chainId, row.loan_id, row.status, ...figureBinds(figures))
    .run();
  return (written.meta?.changes ?? 0) > 0;
}
