/**
 * #3640 — what a start of a loan's last sale, or a purchase in it, is
 * confirmed against. A purchase states the most it takes, the least of each
 * asset it must bring (the whole lot), and that nothing vouches for what the
 * collateral is worth.
 */
import type { CopyAccess } from '../copy/useCopy';
import { exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { allowanceFigure, putBackPrompts } from '../repay/approvalCap';
import { formatSpan, formatUtc } from '../ui/format';
import { startPrice, type LastSaleReview } from './lastSale';

export function lastSaleReceipt(r: LastSaleReview, meta: TokenMetaMap | null, silent: string, copy: Pick<CopyAccess, 'text' | 'format'>): Receipt {
  const { text, format } = copy;
  const s = r.sale;
  const pay = s.payAsset;
  const id = r.loanId.toString();
  const several = s.lot.length > 1;
  if (r.step === 'start') {
    const lot: ReceiptRow[] = s.lot.map((l) => ({ label: text('lastSale.rowForSale'), value: { kind: 'amount', asset: l.asset, amount: l.amount }, binding: false }));
    return {
      title: format('lastSale.startTitle', { id }),
      rows: [
        { label: text('lastSale.rowYouGet'), value: { kind: 'text', text: text('lastSale.youGetNothing') }, binding: true },
        ...lot,
        { label: text('lastSale.rowStartPrice'), value: { kind: 'amount', asset: pay, amount: startPrice(s) }, binding: false },
        { label: text('lastSale.rowFallsTo'), value: { kind: 'amount', asset: pay, amount: s.owed }, binding: false },
        { label: text('lastSale.rowLength'), value: { kind: 'text', text: formatSpan(s.saleFor) }, binding: true },
      ],
      consequences: [text('lastSale.startEndsOrders'), text('lastSale.startThen'), text(several ? 'lastSale.unsoldBasket' : 'lastSale.unsold')],
      prompts: 1,
      readAt: r.readAt,
    };
  }
  const exact = (v: bigint) => exactTokenAmount(v, pay, meta, format);
  return {
    title: format('lastSale.buyTitle', { id }),
    rows: [
      { label: text('lastSale.rowMost'), value: { kind: 'amount', asset: pay, amount: r.most }, binding: true, movesOut: true, note: text('lastSale.mostNote') },
      ...s.lot.map((l): ReceiptRow => ({ label: text('lastSale.rowLeast'), value: { kind: 'amount', asset: l.asset, amount: l.amount }, binding: true })),
      { label: text('lastSale.rowTo'), value: { kind: 'text', text: text('lastSale.toWallet') }, binding: true },
      { label: text('lastSale.rowFallsTo'), value: { kind: 'amount', asset: pay, amount: s.owed }, binding: false },
      { label: text('lastSale.rowEnds'), value: s.endsAt === null ? { kind: 'unknown', why: text('receipt.unknown') } : { kind: 'text', text: formatUtc(s.endsAt) }, binding: false },
      { label: text('lastSale.rowPaidTo'), value: { kind: 'text', text: text('lastSale.paidTo') }, binding: false },
      { label: text('lastSale.rowBalance'), value: { kind: 'amount', asset: pay, amount: r.balance }, binding: false },
      {
        label: text('lastSale.rowApproval'),
        value: {
          kind: 'text',
          text: r.approvalSteps === 0 ? text('lastSale.approvalStands') : format(r.approvalSteps === 2 ? 'lastSale.approvalZeroFirst' : 'lastSale.approvalNeeded', { amount: exact(r.most) }),
        },
        binding: false,
        movesOut: r.approvalSteps > 0,
      },
    ],
    consequences: [
      format('lastSale.loseNoPrice', { asset: silent }),
      ...(several ? [text('lastSale.loseWholeLot')] : []),
      text('lastSale.loseFinal'),
      text('lastSale.loseFirst'),
      text('lastSale.losePriceReturns'),
      ...(r.approvalSteps > 0 ? [format('lastSale.losePutBack', { amount: allowanceFigure(r.allowance, pay, meta, copy) })] : []),
    ],
    prompts: r.approvalSteps + 1,
    afterPrompts: putBackPrompts(r.approvalSteps),
    readAt: r.readAt,
  };
}

/** A figure for a line of text. */
export const figure = (meta: TokenMetaMap | null, format: CopyAccess['format']) => (asset: `0x${string}`, v: bigint) => tokenAmount(v, asset, meta, format);
