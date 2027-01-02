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
 * at the END of the event's block, and every figure is written as they
 * stand there, by the one rule for figures (`loanFigures.ts`). A re-scan of the
 * block reads and writes the same. Where the node can't answer for that block,
 * the loan is read at the pass's settled block instead.
 *
 * Not here, because their own handlers write the figures: the steps whose event
 * states the new total in the row's own terms (an addition of collateral, a
 * swap of it), new terms, a handover, an internal match, and a basket loan's
 * reduction (its collateral is in its legs, `collateralLegs.ts`).
 *
 * The figures a loan OPENED with (`init_*`) are never touched by any of this.
 */
import { redactedError } from '@vaipakam/lib/errorDescription';
import { zeroAddress, type Address, type PublicClient } from 'viem';
import { DIAMOND_LOAN_DETAILS_ABI } from './diamondAbi';
import type { Env } from './env';
import { LAST_EVENT_SET, lastEventBinds, readPosition } from './lastEvent';
import { FIGURES_BLOCK_SET, FIGURES_NOT_LATER, loanFigureBinds, loanFigureValues, loanFiguresSet, type LoanFigures } from './loanFigures';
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

type LoanRead = LoanFigures & { status: number; lender: Address };

type Reader = Pick<PublicClient, 'readContract'>;

async function readFigures(client: Reader, diamond: Address, loanId: number, block: bigint): Promise<LoanRead> {
  return (await client.readContract({
    address: diamond,
    abi: DIAMOND_LOAN_DETAILS_ABI,
    functionName: 'getLoanDetails',
    args: [BigInt(loanId)],
    blockNumber: block,
  })) as unknown as LoanRead;
}

/** Open as the chain shows it at the block read. Before a loan exists the
 *  record is empty, and its status reads as Active: no lender, no loan. */
const isOpen = (f: LoanRead) =>
  f.lender !== zeroAddress &&
  (Number(f.status) === LOAN_STATUS.Active || Number(f.status) === LOAN_STATUS.FallbackPending);

/**
 * Write the loan's figures as they stand at the end of `block`. Returns
 * whether a row was written.
 *
 * A node that keeps no state for an older block must not hold the whole
 * network's index, so a failed read is asked again at `settled`, the settled
 * block this pass works to: as late or later, named, and one the network won't
 * replace. Its figures are recorded as of that block, and the events between
 * are applied without them. When the loan has closed by then, that record
 * states no open loan's figures: the row stays, and the closing event writes
 * its status. When that read fails too this THROWS, so the scan stops before
 * its cursor moves and reads the block again. The network's newest block is
 * never asked: what it says can still be replaced, with no event to correct it.
 */
export async function writeLiveLoanFigures(
  client: Reader,
  diamond: Address,
  env: Pick<Env, 'DB'>,
  chainId: number,
  loanId: number,
  block: bigint,
  settled: bigint,
  now: number,
): Promise<boolean> {
  let figures: LoanRead;
  let of = block;
  try {
    figures = await readFigures(client, diamond, loanId, block);
  } catch (err) {
    if (!(settled > block)) throw err;
    console.warn(
      `[liveLoanFigures] loan ${loanId} on chain ${chainId} could not be read at block ${block}; reading it at the settled block ${settled}`,
      redactedError(err),
    );
    figures = await readFigures(client, diamond, loanId, settled);
    if (!isOpen(figures)) return false;
    of = settled;
  }
  const written = await env.DB.prepare(
    `UPDATE loans
       SET ${loanFiguresSet('principal', 'collateral_asset', 'collateral_token_id', 'collateral_amount', 'interest_rate_bps', 'start_time', 'duration_days', 'last_period_settled_at')},
           updated_at = ?, ${LAST_EVENT_SET}
     WHERE chain_id = ? AND loan_id = ?`,
  )
    // The row's last event is this block's, wherever its figures were read.
    .bind(...loanFigureBinds(of, ...loanFigureValues(figures)), now, ...lastEventBinds(readPosition(block)), chainId, loanId)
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
const ROW_COST: Cost = { external: 1, d1Queries: 3 };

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
 * It does not move the row's last event: no event changed the loan here. The
 * block it read is recorded with the figures, whether or not they differed.
 * Returns how many rows changed.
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
  const at = open ? atBlock : BigInt(row.terminal_block!) - 1n;
  const figures = await readFigures(client, diamond, row.loan_id, at);
  // Only what the chain shows of the loan while it was open: a closed row whose
  // recorded closing block is late (a repaired one) is not given closed figures.
  if (!isOpen(figures)) return false;
  const values = loanFigureValues(figures);
  const written = await env.DB.prepare(
    `UPDATE loans /* last-event: unchanged — the loan's own record read again, no event changed it here */
       SET ${loanFiguresSet('principal', 'collateral_asset', 'collateral_token_id', 'collateral_amount', 'interest_rate_bps', 'start_time', 'duration_days', 'last_period_settled_at')}, updated_at = ?
     WHERE chain_id = ? AND loan_id = ? AND status = ? AND ${FIGURES_NOT_LATER}
       AND (principal IS NOT ? OR collateral_asset IS NOT ? OR collateral_token_id IS NOT ? OR collateral_amount IS NOT ?
            OR interest_rate_bps IS NOT ? OR start_time IS NOT ? OR duration_days IS NOT ? OR last_period_settled_at IS NOT ?)`,
  )
    .bind(...loanFigureBinds(at, ...values), now, chainId, row.loan_id, row.status, Number(at), ...values)
    .run();
  if ((written.meta?.changes ?? 0) > 0) return true;
  await env.DB.prepare(
    `UPDATE loans /* last-event: unchanged — the figures already stood as read, only the block they are of is recorded */
       SET ${FIGURES_BLOCK_SET}
     WHERE chain_id = ? AND loan_id = ? AND status = ?`,
  )
    .bind(Number(at), chainId, row.loan_id, row.status)
    .run();
  return false;
}
