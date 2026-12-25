/** #4533 — the receipt a move between two borrowings is confirmed against:
 *  both loans before and after, and for a sale the amount sold, the least
 *  accepted beside the price guard's value, and what that least pays. */
import type { CopyAccess } from '../copy/useCopy';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { changeRows, collateralChange, riskBar } from '../risk/riskChange';
import type { MoveReview } from './moveReview';

export function moveReceipt(r: MoveReview, copy: Pick<CopyAccess, 'text' | 'format'>): Receipt {
  const { text, format } = copy;
  const unknown = { kind: 'unknown' as const, why: text('receipt.unknown') };
  const { from, to, sale, draft } = r;
  const token = from.loan.collateralAsset;
  const owed = to.loan.principalAsset;
  const left = from.loan.collateralAmount - draft.amount;
  const fromChange = collateralChange(from.loan, from.healthFactor, from.ltvBps, left);
  const loanName = (id: bigint) => format('move.loan', { id: id.toString() });
  const of = (id: bigint, rows: readonly ReceiptRow[]): ReceiptRow[] => rows.map((row) => ({ ...row, label: format('move.rowOf', { loan: loanName(id), what: row.label }) }));
  const amount = (label: string, asset: `0x${string}`, v: bigint | null, binding: boolean): ReceiptRow => ({ label, value: v === null ? unknown : { kind: 'amount', asset, amount: v }, binding });

  const saleRows: ReceiptRow[] = sale
    ? [
        amount(text('move.rowSold'), token, draft.amount, true),
        amount(text('move.rowGuard'), owed, sale.expected, false),
        amount(text('move.rowLeast'), owed, sale.least, true),
        ...(sale.share?.full
          ? [amount(text('move.rowPayoff'), owed, sale.payoff, false)]
          : sale.share
            ? [amount(text('move.rowPrincipalPaid'), owed, sale.share.principal, true), amount(text('move.rowCharge'), owed, sale.charge, false)]
            : []),
      ]
    : [];
  const toRows: ReceiptRow[] =
    r.kind === 'add'
      ? [amount(text('addColl.rowBefore'), token, to.loan.collateralAmount, false), amount(text('addColl.rowAfter'), token, to.loan.collateralAmount + draft.amount, true), ...changeRows(to.change, to, to.loan, copy)]
      : sale?.share?.full
        ? [{ label: text('move.rowAfterFull'), value: { kind: 'text', text: text('move.closed') }, binding: true }]
        : changeRows(to.change, to, to.loan, copy);

  return {
    title: format('move.title', { from: draft.from.toString(), to: draft.to.toString() }),
    rows: [
      ...(sale ? saleRows : [amount(text('move.rowMoved'), token, draft.amount, true)]),
      ...of(draft.from, [
        amount(text('addColl.rowBefore'), token, from.loan.collateralAmount, false),
        amount(text('addColl.rowAfter'), token, left, true),
        amount(text('takeBack.rowMax'), token, from.maxWithdrawable, false),
        ...changeRows(fromChange, from, from.loan, copy),
      ]),
      ...of(draft.to, toRows),
    ],
    consequences: [
      text('move.together'),
      format('move.closer', { from: draft.from.toString() }),
      ...(sale ? [text('move.leftover'), text('move.seen')] : []),
      text('takeBack.limitMoves'),
      text('takeBack.afterFigures'),
    ],
    risk: [
      { of: loanName(draft.from), risk: riskBar(fromChange) },
      { of: loanName(draft.to), risk: riskBar(to.change) },
    ].flatMap((x) => (x.risk ? [{ ...x.risk, of: x.of }] : [])),
    prompts: 1,
    readAt: r.readAt,
  };
}
