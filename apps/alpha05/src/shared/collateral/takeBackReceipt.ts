/**
 * LN-32 — the receipt taking back collateral is confirmed against
 * (RB-CONFIDENCE): the amount taken back, the collateral before and after,
 * where it goes (the holder's own vault), the protocol's most that can be taken back now, the loan's
 * health factor and loan-to-value now and after (#4531), and every consequence: the loan moves
 * closer to liquidation, the protocol checks its limits again when the
 * withdrawal confirms (so a price move before then can refuse it, with
 * nothing moved), and the finish card states the protocol's own figures
 * after.
 */
import type { CopyAccess } from '../copy/useCopy';
import type { Receipt } from '../receipt/types';
import type { TokenMetaMap } from '../reads/tokens';
import { routedDestination, routeNotes } from '../protection/payoutCopy';
import { changeRows, collateralChange, riskBar } from '../risk/riskChange';
import type { TakeBackReview } from './takeBackReview';

export function takeBackReceipt(r: TakeBackReview, _meta: TokenMetaMap | null, copy: Pick<CopyAccess, 'text' | 'format'>): Receipt {
  const { text, format } = copy;
  const loan = r.loan;
  const asset = loan.collateralAsset;
  const unknown = { kind: 'unknown' as const, why: text('receipt.unknown') };
  const to = destination(r, copy);
  const change = collateralChange(loan, r.healthFactor, r.ltvBps, loan.collateralAmount - r.amount);
  const rows: Receipt['rows'] = [
    { label: text('takeBack.rowAmount'), value: { kind: 'amount', asset, amount: r.amount }, binding: true },
    { label: text('addColl.rowBefore'), value: { kind: 'amount', asset, amount: loan.collateralAmount }, binding: false },
    { label: text('addColl.rowAfter'), value: { kind: 'amount', asset, amount: loan.collateralAmount - r.amount }, binding: true },
    { label: text('takeBack.rowTo'), value: to === null ? unknown : { kind: 'text', text: to }, binding: true },
    { label: text('takeBack.rowMax'), value: r.maxWithdrawable === null ? unknown : { kind: 'amount', asset, amount: r.maxWithdrawable }, binding: false },
    ...changeRows(change, r, loan, copy),
  ];
  const consequences = [
    text('takeBack.closer'),
    ...routeNotes(r.route, r.protection, copy),
    text('takeBack.limitMoves'),
    text('takeBack.afterFigures'),
    text('takeBack.pauseHolds'),
  ];
  return { title: format('takeBack.title', { id: r.loanId.toString() }), rows, consequences, risk: riskBar(change), prompts: 1, readAt: r.readAt };
}

/** Where the collateral goes: the holder's own vault, as free balance
 *  (#3710); the wallet is reached by the vault's own Withdraw. */
export function destination(r: Pick<TakeBackReview, 'route' | 'protection'>, copy: Pick<CopyAccess, 'text' | 'format'>): string | null {
  return routedDestination(r.route, r.protection, copy);
}
