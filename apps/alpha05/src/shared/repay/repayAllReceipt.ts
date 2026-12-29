/**
 * #4740 — the receipt Repay all parts is confirmed against (RB-CONFIDENCE):
 * each part's figure now and at most by the shared moment, the totals that
 * leave the wallet, what the approval lets the protocol take, which collateral
 * each part returns and where it goes, and every consequence. Every amount is the
 * protocol's own settlement figure; the totals are their sums.
 */
import type { CopyAccess } from '../copy/useCopy';
import { figured, textValue, type Receipt } from '../receipt/types';
import { tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { assetAmount } from '../positions/assetAmount';
import { positionTokenText, type ReadNetwork } from '../positions/positionTokenText';
import { formatUtc } from '../ui/format';
import { allowanceFigure, approvalRowText, lateConfirmationLines } from './approvalCap';
import { orderHold, STATUS_FALLBACK_PENDING } from '../eligibility/repay';
import { repayAllPrompts, repayAllPutBackPrompts, type RepayAllReview } from './repayAll';

export function repayAllReceipt(r: RepayAllReview, meta: TokenMetaMap | null, copy: Pick<CopyAccess, 'text' | 'format'>, on: ReadNetwork): Receipt {
  const { text, format } = copy;
  const asset = r.asset;
  const by = formatUtc(Number(r.by));

  const rows: Receipt['rows'] = [
    ...r.parts.map((p) => ({
      label: format('repayAll.rowPart', { id: p.loanId.toString() }),
      value: { kind: 'amount' as const, asset, amount: p.now },
      binding: false,
      note: figured((x) => format('repayAll.partAtMost', { amount: tokenAmount(p.atBy, asset, meta, format, x), time: by })),
    })),
    { label: text('repay.rowNow'), value: { kind: 'amount', asset, amount: r.totalNow }, binding: true, movesOut: true },
    { label: format('repay.rowBy', { time: by }), value: { kind: 'amount', asset, amount: r.totalBy }, binding: true, movesOut: true },
    // Each part's own collateral, by asset and amount, and the borrower
    // position whose holder collects it: the batch returns every part's.
    ...r.parts.map((p) => ({
      label: format('repayAll.rowCollateralOf', { id: p.loanId.toString() }),
      value: textValue(
        figured((x) =>
          format('repay.collateralTo', {
            amount: assetAmount(
              { asset: p.loan.collateralAsset, assetType: p.loan.collateralAssetType, amount: p.loan.collateralAmount, tokenId: p.loan.collateralTokenId, quantity: p.loan.collateralQuantity },
              meta,
              format,
              x,
            ),
            id: positionTokenText(p.loan.borrowerTokenId, on),
          }),
        ),
      ),
      binding: true,
    })),
    { label: text('repay.rowLender'), value: { kind: 'text', text: text('repayAll.lendersGet') }, binding: false },
    { label: text('repay.rowBalance'), value: { kind: 'amount', asset, amount: r.balance }, binding: false },
    {
      label: text('repay.rowApproval'),
      value: { kind: 'text', text: approvalRowText({ allowance: r.allowance, steps: r.approvalSteps, cap: r.totalBy }, asset, meta, copy) },
      binding: false,
      movesOut: r.approvalSteps > 0,
    },
  ];

  const anyFull = r.parts.some((p) => p.loan.useFullTermInterest);
  const anyProRata = r.parts.some((p) => !p.loan.useFullTermInterest);
  const consequences = [
    text('repayAll.allOrNone'),
    ...(anyFull ? [text('repay.loseFull')] : []),
    ...(anyProRata ? [text('repay.loseGrows')] : []),
    ...lateConfirmationLines({ capped: r.capped, time: by, totalNow: r.totalNow, totalBy: r.totalBy }, copy),
    ...(r.approvalSteps > 0 ? [format('repay.losePutBack', { amount: allowanceFigure(r.allowance, asset, meta, copy) })] : []),
    ...r.parts.filter((p) => p.repayWindow === 'waitsForPrice').map((p) => format('repayAll.waitsForPrice', { id: p.loanId.toString() })),
    ...r.parts.filter((p) => p.repayWindow === 'fullOnly').map((p) => format('repayAll.fullOnly', { id: p.loanId.toString() })),
    ...r.parts.filter((p) => p.loan.status === STATUS_FALLBACK_PENDING).map((p) => format('repayAll.cure', { id: p.loanId.toString() })),
    ...r.parts.filter((p) => orderHold(p) === 'taken-down').map((p) => format('repayAll.orderTakenDown', { id: p.loanId.toString() })),
    ...r.parts.flatMap((p) =>
      p.refinance === null ? [format('repayAll.refinanceUnread', { id: p.loanId.toString() })] : p.refinance.live ? [format('repay.refinanceStays', { id: p.refinance.offerId.toString() })] : [],
    ),
    ...(r.dryRun.kind === 'after-approval' ? [text('repayAll.checkedAfterApproval')] : []),
    ...(r.balance >= r.totalNow && r.balance < r.totalBy ? [figured((x) => format('repay.loseBalance', { amount: tokenAmount(r.balance, asset, meta, format, x) }))] : []),
  ];

  return {
    title: format('repayAll.title', { id: r.borrowingId.toString(), count: String(r.parts.length) }),
    rows,
    consequences,
    prompts: repayAllPrompts(r),
    afterPrompts: repayAllPutBackPrompts(r),
    readAt: r.readAt,
  };
}
