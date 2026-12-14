/**
 * #4444 — the "All in" receipt row: the yearly figure from `allInCost`, the
 * sum in words one tap away, and what it leaves out under it. Shown only
 * where the reader is or would be the borrower.
 */
import type { CopyAccess } from '../copy/useCopy';
import { figured, textValue, type ReceiptRow, type ReceiptText } from '../receipt/types';
import { formatBps } from '../ui/format';
import { allInCost, hundredthsText, tenthsText, termHundredthsUp, type AllInCost, type AllInParts, type AllInUnknown } from './allInCost';

/** How the fee in the sum was read. */
export type AllInFeeBasis =
  /** The fee this borrower pays now, after any discount (the protocol's preview). */
  | 'own'
  /** The list fee for the term: a fee discount can only lower it. */
  | 'list';

export interface AllInRowInput extends AllInParts {
  /** The agreed yearly interest rate, in basis points. */
  rateBps: bigint;
  feeBasis: AllInFeeBasis;
  /** Interest by time (an early repayment pays less interest) rather than
   *  the full term's interest whatever the repayment date. */
  proRata: boolean;
  /** Under the full term's interest, whether the loan allows partial
   *  repayments, which lower the future interest on what they repay. */
  partialRepay: boolean;
  /** The row's label; defaults to "All in". */
  label?: string;
}

const WHY_KEY: Record<AllInUnknown, 'allIn.whyFee' | 'allIn.whyNothing' | 'allIn.whyTerm'> = {
  fee: 'allIn.whyFee',
  'nothing-received': 'allIn.whyNothing',
  term: 'allIn.whyTerm',
};

/** The row; `amount(value, exact)` writes a figure in the lending asset. */
export function allInRow(
  input: AllInRowInput,
  amount: (value: bigint, exact: boolean) => string,
  copy: Pick<CopyAccess, 'text' | 'format'>,
): ReceiptRow {
  const { text, format } = copy;
  const cost = allInCost(input);
  const label = input.label ?? text('allIn.row');
  const leaves: ReceiptText = `${text('allIn.leaves')} ${text(input.proRata ? 'allIn.early' : input.partialRepay ? 'allIn.earlyFullTermPartial' : 'allIn.earlyFullTerm')}`;
  if (cost.kind === 'unknown') {
    return { label, value: { kind: 'unknown', why: text(WHY_KEY[cost.why]) }, binding: false, note: leaves };
  }
  const rate = formatBps(input.rateBps);
  const days = cost.termDays.toString();
  const pct = tenthsText(cost.tenths);
  const line = figured((exact) =>
    format(input.feeBasis === 'list' ? 'allIn.lineList' : 'allIn.line', {
      pct,
      rate,
      fee: amount(cost.fee, exact),
      days,
      received: amount(cost.received, exact),
    }),
  );
  return {
    label,
    value: textValue(line),
    // A figure worked out from the bound terms, never itself a term.
    binding: false,
    note: leaves,
    sum: { label: text('allIn.sumTitle'), body: sumWords(cost, rate, input.feeBasis, amount, copy) },
  };
}

/** The sum in words, each figure in its step. */
export function sumWords(
  c: Extract<AllInCost, { kind: 'known' }>,
  rate: string,
  basis: AllInFeeBasis,
  amount: (value: bigint, exact: boolean) => string,
  copy: Pick<CopyAccess, 'format'>,
): ReceiptText[] {
  const { format } = copy;
  const days = c.termDays.toString();
  return [
    figured((exact) => format('allIn.sumInterest', { interest: amount(c.interest, exact), rate, amount: amount(c.amount, exact), days })),
    figured((exact) => format(basis === 'list' ? 'allIn.sumFeeList' : 'allIn.sumFee', { fee: amount(c.fee, exact) })),
    figured((exact) => format('allIn.sumReceived', { received: amount(c.received, exact), amount: amount(c.amount, exact) })),
    figured((exact) => format('allIn.sumTotal', { total: amount(c.total, exact), termPct: hundredthsText(termHundredthsUp(c)), days })),
    format('allIn.sumYear', { days, pct: tenthsText(c.tenths) }),
  ];
}

/** Whether a viewer of an offer's page would be its borrower, on a plain
 *  loan: a lender's open offer it did not post, or its own open request.
 *  Never on a lender's view, a sale or offset listing, or a rental. Not on a
 *  refinance request either: its new principal pays the old lender, so the
 *  borrower receives none of it and the line's base does not apply. */
export function viewerWouldBorrow(p: { viewer: boolean; mine: boolean; lend: boolean; erc20: boolean; open: boolean; purpose: string }): boolean {
  return p.viewer && p.erc20 && p.open && p.purpose === 'plain' && (p.lend ? !p.mine : p.mine);
}
