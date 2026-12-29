/**
 * The receipt a buyer signs against when taking a sale listing: what leaves
 * the wallet, the running loan whose lender position it buys, what that
 * loan owes and holds now as the protocol reads it, who is paid ahead of
 * the buyer, and every consequence. It states facts and recommends nothing.
 * A figure the protocol could not read is stated as unknown.
 */
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { equivalentText } from '../reads/numeraireValue';
import { exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { formatBps, formatScaled, formatUtc } from '../ui/format';
import { needsApproval, promptCount, valueRows, ZERO, type AcceptReview } from './acceptReview';
import { lenderTermConsequences, lenderTermRows } from './lenderReceipt';
import { saleInterestToDue, saleTopUp, type SaleCollateral, type SaleFacts } from './saleFacts';
import { loanRiskKey, settlementOf } from '../risk/keyRisks';
import { whatIfSection, type PriceRisk } from '../whatIf/whatIf';

type Hex = `0x${string}`;

/** What the loan holds and what it is worth now: the listing's own value rows
 *  for one asset, and each asset with its own value for a basket (whose
 *  offer names no single collateral to value). A basket's amounts and
 *  opening limits are what the buyer signs, so those rows bind. */
function collateralRows(c: SaleCollateral, r: AcceptReview, meta: TokenMetaMap | null, copy: Pick<CopyAccess, 'text' | 'format'>): ReceiptRow[] {
  const values = valueRows(r, meta, copy);
  if (c.kind === 'single') return [{ label: copy.text('saleTake.rowCollateral'), value: { kind: 'amount', asset: c.asset, amount: c.amount }, binding: false }, ...values];
  const legs = c.legs.flatMap((l, i): ReceiptRow[] => {
    const at = { n: String(i + 1), total: String(c.legs.length) };
    return [
      { label: copy.format('saleTake.rowCollateralLeast', at), value: { kind: 'amount', asset: l.asset, amount: l.amount }, binding: true },
      { label: copy.format('saleTake.rowOpeningLimit', at), value: { kind: 'text', text: copy.format('saleTake.openingLimit', { limit: formatBps(BigInt(l.openingCapBps)) }) }, binding: true },
      {
        label: copy.format('saleTake.rowCollateralValueOf', at),
        value: l.value === null ? { kind: 'unknown', why: copy.text('numeraire.rowUnread') } : { kind: 'text', text: equivalentText({ kind: 'value', value: l.value }, r.values.unit, l.asset, copy) },
        binding: false,
      },
    ];
  });
  return [...legs, ...values.slice(0, 1)];
}

export function saleReceipt(r: AcceptReview, sale: SaleFacts, meta: TokenMetaMap | null, copy: Pick<CopyAccess, 'text' | 'format'>, now: number): Receipt {
  const { text, format } = copy;
  const o = r.offer;
  const lending = o.lendingAsset;
  const pay = r.preview.effectivePrincipal;
  const unknown = { kind: 'unknown' as const, why: text('receipt.unknown') };
  const amount = (asset: Hex, value: bigint) => ({ kind: 'amount' as const, asset, amount: value });
  const line = (label: CopyKey, value: string, binding: boolean): ReceiptRow => ({ label: text(label), value: { kind: 'text', text: value }, binding });
  const top = saleTopUp(sale, o.interestRateBps, now);
  const basket = sale.collateral.kind === 'basket';
  // What the running loan pays the lender side from now to its due date,
  // and the most the treasury's share of it can be: at the rate a sale
  // leaves on the loan, or the higher one an announced rise could leave if
  // the purchase lands after it (a fee discount can lower either).
  const interestToDue = saleInterestToDue(sale, now);
  const shareToDue = (interestToDue * sale.mostTreasuryFeeBps) / 10_000n;
  // The running loan's own risk: its loan-to-value now against the
  // liquidation ratio it was opened with, not a new loan's.
  const price: PriceRisk =
    r.lendingClass === 'illiquid' || r.collateralClass === 'illiquid'
      ? { kind: 'illiquid' }
      : sale.risk !== null && sale.liquidationLtvBps !== null
        ? { kind: 'ratio', ltvBps: sale.risk.ltvBps, liqLtvBps: sale.liquidationLtvBps }
        : sale.risk !== null && basket
          ? { kind: 'ratio', ltvBps: sale.risk.ltvBps, liqLtvBps: basketLiquidationLtv(sale.risk) }
          : { kind: 'unread' };

  const rows: ReceiptRow[] = [
    { label: text('saleTake.rowPay'), value: amount(lending, pay), binding: true, movesOut: true },
    // The sale retires the seller's token and mints the buyer a new one, so
    // the position is named by its loan, never by the seller's token id.
    line('saleTake.rowBuy', format('saleTake.buyValue', { id: sale.loanId.toString() }), true),
    line('saleTake.rowSeller', o.creator, false),
    line('saleTake.rowFee', text('saleTake.feeNone'), true),
    line('saleTake.rowLoanRate', format('accept.rate', { rate: formatBps(sale.loanRateBps) }), true),
    line('saleTake.rowSaleRate', format('accept.rate', { rate: formatBps(o.interestRateBps) }), true),
    line('saleTake.rowInterestToDue', exactTokenAmount(interestToDue, lending, meta, format), false),
    line(
      'saleTake.rowShare',
      format(sale.mostTreasuryFeeBps > sale.treasuryFeeBps ? 'saleTake.shareRise' : 'saleTake.shareValue', {
        rate: formatBps(sale.treasuryFeeBps),
        most: formatBps(sale.mostTreasuryFeeBps),
        amount: exactTokenAmount(shareToDue, lending, meta, format),
      }),
      false,
    ),
    {
      label: text('saleTake.rowTopUp'),
      value:
        top.kind === 'none'
          ? { kind: 'text', text: text('saleTake.topUpNone') }
          : top.kind === 'atMost'
            ? { kind: 'text', text: format('saleTake.topUpAtMost', { amount: exactTokenAmount(top.amount, lending, meta, format) }) }
            : { kind: 'text', text: text('saleTake.topUpUnbounded') },
      binding: false,
    },
    sale.sellerClaimsAhead > 0n
      ? { label: text('saleTake.rowAhead'), value: amount(lending, sale.sellerClaimsAhead), binding: false }
      : line('saleTake.rowAhead', text('saleTake.aheadNone'), false),
    // The seller's own unpaid interest becomes one more claim ahead of the
    // buyer at the sale, and grows until the fill.
    line(
      'saleTake.rowSellerEarned',
      format('saleTake.sellerEarnedValue', { amount: exactTokenAmount(sale.sellerEarnedNow, lending, meta, format) }),
      false,
    ),
    ...(sale.sellerPaidAtSale > 0n ? [{ label: text('saleTake.rowSellerPaid'), value: amount(lending, sale.sellerPaidAtSale), binding: false }] : []),
    line('saleTake.rowHeld', format('saleTake.heldValue', { amount: exactTokenAmount(sale.heldNow, lending, meta, format) }), false),
    ...(sale.advance !== null ? [{ label: text('saleTake.rowAdvance'), value: amount(lending, sale.advance.owed), binding: false }] : []),
    line('saleTake.rowBorrower', sale.borrowerHolder, false),
    // The address the loan records, when a transfer of the borrower
    // position has not been consolidated yet.
    ...(sale.borrower.toLowerCase() !== sale.borrowerHolder.toLowerCase() ? [line('saleTake.rowBorrowerRecorded', sale.borrower, false)] : []),
    { label: text('saleTake.rowOwed'), value: sale.owedNow === null ? unknown : amount(lending, sale.owedNow), binding: false },
    { label: text('saleTake.rowPrincipal'), value: amount(lending, sale.principal), binding: false },
    ...collateralRows(sale.collateral, r, meta, copy),
    {
      label: text('saleTake.rowRisk'),
      value:
        sale.risk === null
          ? unknown
          : { kind: 'text', text: format('saleTake.riskValue', { hf: formatScaled(sale.risk.healthFactor), ltv: formatBps(sale.risk.ltvBps) }) },
      binding: false,
    },
    line('saleTake.rowDue', format(sale.pastDue ? 'saleTake.duePast' : 'saleTake.dueValue', { due: formatUtc(sale.dueAt), grace: formatUtc(sale.graceEnd) }), false),
    // The signature binds the running loan's term, as the protocol checks it.
    line('saleTake.rowTerm', format('saleTake.termValue', { days: sale.durationDays.toString() }), true),
    // The listing carries the running loan's own lifecycle terms, and the
    // signature binds each of them.
    ...lenderTermRows(r, copy),
    line('accept.rowVault', r.vault === ZERO ? text('accept.vaultNew') : r.vault, false),
    {
      label: text('accept.rowApproval'),
      value: {
        kind: 'text',
        text: needsApproval(r)
          ? format(r.approvalSteps === 2 ? 'accept.approvalZeroFirst' : 'accept.approvalNeeded', { amount: exactTokenAmount(pay, lending, meta, format) })
          : text('accept.approvalEnough'),
      },
      binding: false,
      movesOut: needsApproval(r),
    },
  ];

  const consequences = [
    text('saleTake.loseAsItStands'),
    ...(basket ? [text('saleTake.loseBasketBound'), text('saleTake.loseBasketSold')] : []),
    ...(sale.sellerClaimsAhead > 0n ? [text('saleTake.loseAhead')] : []),
    text('saleTake.loseSellerEarned'),
    ...(sale.sellerPaidAtSale > 0n ? [text('saleTake.loseSellerPaid')] : []),
    ...(sale.advance !== null ? [text('saleTake.loseAdvance')] : []),
    ...(top.kind === 'none' ? [] : [text('saleTake.loseTopUp')]),
    text('lendAccept.loseDefault'),
    ...(r.lendingClass === 'illiquid' ? [text('lendAccept.loseIlliquidLending')] : []),
    ...(r.collateralClass === 'illiquid' ? [text('lendAccept.loseIlliquidCollateral')] : []),
    ...(r.lendingClass !== 'illiquid' && r.collateralClass !== 'illiquid' ? [text('lendAccept.loseLiquidation')] : []),
    text('lendAccept.loseLocked'),
    ...lenderTermConsequences(o, copy),
    text('lendAccept.loseShare'),
    text('lendAccept.losePosition'),
    text('lendAccept.losePause'),
    text('saleTake.loseFirst'),
    text('accept.loseBinding'),
  ];

  return {
    title: format('saleTake.title', { id: sale.loanId.toString() }),
    rows,
    consequences,
    ifWrong: text(loanRiskKey('lender', settlementOf(r.lendingClass, r.collateralClass))),
    sections: [
      whatIfSection(
        {
          side: 'lender',
          price,
          interest: interestToDue,
          interestText: (a) => tokenAmount(a, lending, meta, format),
          fullTermInterest: o.useFullTermInterest,
          graceSeconds: sale.graceSeconds,
          lateFee: r.lateFee,
          earlyLine: saleEarlyLine(sale, o.useFullTermInterest, interestToDue, now, (a) => tokenAmount(a, lending, meta, format), copy),
        },
        copy,
      ),
    ],
    prompts: promptCount(r),
    readAt: r.readAt,
  };
}

/** The loan-to-value at which a basket loan can be liquidated now. Its record
 *  has no single line: the health factor is what the assets cover, each at
 *  its own line, over the debt, and the loan-to-value is the debt over their
 *  whole value, so the two multiplied are the line the basket has as a
 *  whole. It holds while the assets' prices move together. */
export function basketLiquidationLtv(risk: { ltvBps: bigint; healthFactor: bigint }): bigint {
  return (risk.ltvBps * risk.healthFactor) / 10n ** 18n;
}

/** The early-repayment illustration for a buyer: measured from now, not
 *  from the loan's start, with the claims paid ahead of the buyer named.
 *  A full-term loan's least interest is fixed when its interest clock
 *  starts (`LibLoanClock.minimumInterestSeconds`), so a later pause moves
 *  the due date without raising it: on a paused loan, or one whose pause
 *  record was not read, the interest to the due date is only an upper
 *  bound for an early repayment, and the line says so. */
export function saleEarlyLine(
  sale: Pick<SaleFacts, 'dueAt' | 'pauseCredit'>,
  fullTerm: boolean,
  interestToDue: bigint,
  now: number,
  amountText: (a: bigint) => string,
  copy: Pick<CopyAccess, 'format'>,
): string {
  const full = amountText(interestToDue);
  if (fullTerm) {
    return copy.format(sale.pauseCredit > 0n ? 'saleTake.earlyFullPaused' : 'saleTake.earlyFull', { full });
  }
  const mid = now + Math.floor(Math.max(0, sale.dueAt - now) / 2);
  return copy.format('saleTake.earlyProRata', { date: formatUtc(mid), half: amountText(interestToDue / 2n), full });
}
