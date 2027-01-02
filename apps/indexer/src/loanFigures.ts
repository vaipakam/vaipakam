/**
 * The one way a loan's figures are written to its row.
 *
 * WHAT A FIGURE IS. The columns that say what an open loan is worth and on what
 * terms: {@link LOAN_FIGURE_COLUMNS}. They reach the row from an event that
 * states them, from a read of the loan's record at the event's block, and from
 * reads at the pass's settled block (a healed, repaired or re-read row).
 *
 * THE RULE. The row keeps the block its figures were taken at
 * (`figures_block`). A write names the block it knows the loan at, and applies
 * unless the row already has figures of a later one, so the figures and the
 * block they stand for move together and only forwards. The same block applies
 * again, so a block scanned twice writes the same.
 *
 * WHY NOT THE LAST EVENT'S BLOCK. A row's last event may be one that changes no
 * figure (a new holder), and a figure must not be refused because of it.
 *
 * A WRITE AHEAD OF THE SCAN CARRIES EVERY FIGURE. A read at a block the scan has
 * not reached stands for every change up to that block, and the changes between
 * are then refused; so it writes the whole set ({@link loanFigureValues}). A
 * write at the event's own block may name only what the event changed: every
 * earlier change is in the row by then, because blocks are scanned in order.
 */
import type { Address } from 'viem';

export const LOAN_FIGURE_COLUMNS = [
  'principal',
  'collateral_asset',
  'collateral_token_id',
  'collateral_amount',
  'interest_rate_bps',
  'start_time',
  'duration_days',
  'last_period_settled_at',
] as const;

export type LoanFigureColumn = (typeof LOAN_FIGURE_COLUMNS)[number];

type FigureValue = string | number;

/** Whether the row's figures are of the bound block or an earlier one. */
export const FIGURES_NOT_LATER = 'COALESCE(figures_block, 0) <= ?';

/** `column = …` for one figure. Takes two binds: the block, the value. */
export const loanFigureAssignment = (column: LoanFigureColumn): string =>
  `${column} = CASE WHEN ${FIGURES_NOT_LATER} THEN ? ELSE ${column} END`;

/** `figures_block = …`. Takes one bind: the block. SET expressions read the row
 *  as it was, so every figure of one write is judged by the same stored block. */
export const FIGURES_BLOCK_SET = 'figures_block = MAX(COALESCE(figures_block, 0), ?)';

/** The SET fragment of a write of these figures, bound by
 *  {@link loanFigureBinds} with the values in the same order. Call it with
 *  literal names, so the statement is still checked against the schema. */
export function loanFiguresSet(...columns: LoanFigureColumn[]): string {
  return [...columns.map(loanFigureAssignment), FIGURES_BLOCK_SET].join(', ');
}

/** The binds of {@link loanFiguresSet}: the block the figures are of, and one
 *  value for each column. */
export function loanFigureBinds(block: bigint | number, ...values: FigureValue[]): FigureValue[] {
  const at = Number(block);
  return [...values.flatMap((v) => [at, v]), at];
}

/** What `getLoanDetails` says of the figures. */
export interface LoanFigures {
  principal: bigint;
  collateralAsset: Address;
  collateralTokenId: bigint;
  collateralAmount: bigint;
  interestRateBps: bigint;
  startTime: bigint;
  durationDays: bigint;
  /** The end of the loan's closed interest periods, the contract's own stored
   *  figure. Events announce it with paused time counted in, which every reader
   *  of the column adds itself. */
  lastPeriodicInterestSettledAt: bigint;
}

/** Every figure of one read, in the order of {@link LOAN_FIGURE_COLUMNS}. */
export function loanFigureValues(d: LoanFigures): FigureValue[] {
  return [
    d.principal.toString(),
    d.collateralAsset.toLowerCase(),
    d.collateralTokenId.toString(),
    d.collateralAmount.toString(),
    Number(d.interestRateBps),
    Number(d.startTime),
    Number(d.durationDays),
    Number(d.lastPeriodicInterestSettledAt),
  ];
}
