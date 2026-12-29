/**
 * #3334 — what a start of the sale of an overdue loan's NFT, or a purchase in
 * it, is confirmed against. A purchase states the most it takes and the exact
 * token it brings, with the collection's address in full.
 */
import type { CopyAccess } from '../copy/useCopy';
import { exactTokenAmount, type TokenMetaMap } from '../reads/tokens';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { allowanceFigure, putBackPrompts } from '../repay/approvalCap';
import { formatUtc } from '../ui/format';
import { assetAmount } from './assetAmount';
import type { NftSaleReview } from './nftSale';

export function nftSaleReceipt(r: NftSaleReview, meta: TokenMetaMap | null, copy: Pick<CopyAccess, 'text' | 'format'>): Receipt {
  const { text, format } = copy;
  const id = r.loanId.toString();
  const pay = r.lot.payAsset;
  const nft = assetAmount({ asset: r.lot.collection, assetType: r.lot.assetType, amount: 0n, tokenId: r.lot.tokenId, quantity: r.lot.quantity }, meta, format);
  const row = (label: string, value: string, binding = false): ReceiptRow => ({ label, value: { kind: 'text', text: value }, binding });
  if (r.step === 'start')
    return {
      title: format('nftSale.startTitle', { id }),
      rows: [
        row(text('lastSale.rowYouGet'), text('lastSale.youGetNothing'), true),
        row(text('nftSale.rowNft'), nft),
        row(text('nftSale.rowFirstPrice'), text('nftSale.firstPriceText')),
        row(text('nftSale.rowFallsTo'), text('nftSale.fallsToText')),
      ],
      consequences: [text('nftSale.startThen'), text('nftSale.startMarket'), text('nftSale.leadLender')],
      prompts: 1,
      readAt: r.readAt,
    };
  const s = r.sale;
  const exact = exactTokenAmount(r.most, pay, meta, format);
  return {
    title: format('nftSale.buyTitle', { id }),
    rows: [
      {
        label: text('lastSale.rowMost'),
        value: { kind: 'amount', asset: pay, amount: r.most },
        binding: true,
        movesOut: true,
        note: text(s.price !== null && r.most > s.price ? 'nftSale.mostNoteEnd' : 'nftSale.mostNote'),
      },
      { label: text('nftSale.rowPriceNow'), value: s.price === null ? { kind: 'unknown', why: text('receipt.unknown') } : { kind: 'amount', asset: pay, amount: s.price }, binding: false },
      { ...row(text('nftSale.rowGet'), nft, true), note: r.lot.collection },
      row(text('lastSale.rowTo'), text('lastSale.toWallet'), true),
      { label: text('nftSale.rowEndPrice'), value: s.endPrice === null ? { kind: 'unknown', why: text('receipt.unknown') } : { kind: 'amount', asset: pay, amount: s.endPrice }, binding: false, note: text('nftSale.endPriceNote') },
      row(text('nftSale.rowReaches'), s.reachesAt === null ? text('nftSale.reached') : formatUtc(s.reachesAt)),
      row(text('lastSale.rowPaidTo'), text('nftSale.paidTo')),
      { label: text('lastSale.rowBalance'), value: { kind: 'amount', asset: pay, amount: r.balance }, binding: false },
      {
        ...row(
          text('lastSale.rowApproval'),
          r.approvalSteps === 0 ? text('lastSale.approvalStands') : format(r.approvalSteps === 2 ? 'lastSale.approvalZeroFirst' : 'lastSale.approvalNeeded', { amount: exact }),
        ),
        movesOut: r.approvalSteps > 0,
      },
    ],
    consequences: [
      text('nftSale.noValue'),
      text('nftSale.loseFinal'),
      text('nftSale.loseFirst'),
      ...(r.approvalSteps > 0 ? [format('lastSale.losePutBack', { amount: allowanceFigure(r.allowance, pay, meta, copy) })] : []),
    ],
    prompts: r.approvalSteps + 1,
    afterPrompts: putBackPrompts(r.approvalSteps),
    readAt: r.readAt,
  };
}
