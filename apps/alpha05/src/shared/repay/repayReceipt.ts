/**
 * LN-21 / LN-16 — the receipt a full repayment is confirmed against
 * (RB-CONFIDENCE): what leaves the wallet now and at most, what the
 * approval lets the protocol take, where the collateral goes, and every
 * consequence. Every amount is the protocol's own settlement figure.
 * #4211: paid from the vault, the wallet rows give way to where it is paid
 * from and what the vault can pay; no approval is asked or put back.
 */
import type { CopyAccess } from '../copy/useCopy';
import { figured, textValue, type Receipt } from '../receipt/types';
import { tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { assetAmount } from '../positions/assetAmount';
import { positionTokenText, type ReadNetwork } from '../positions/positionTokenText';
import { formatUtc } from '../ui/format';
import { allowanceFigure, approvalRowText, lateConfirmationLines } from './approvalCap';
import { orderHold, STATUS_FALLBACK_PENDING } from '../eligibility/repay';
import { paysAsBorrower, promptCount, putBackPromptCount, type RepayReview } from './repayReview';

type Hex = `0x${string}`;

export function repayReceipt(r: RepayReview, account: Hex, meta: TokenMetaMap | null, copy: Pick<CopyAccess, 'text' | 'format'>, on: ReadNetwork): Receipt {
  const { text, format } = copy;
  const loan = r.loan;
  const borrowerToken = positionTokenText(loan.borrowerTokenId, on);
  const asset = loan.principalAsset;
  const by = formatUtc(Number(r.payoff.by));
  const borrower = paysAsBorrower(r, account);
  const fromVault = r.source === 'vault';
  const spendable = fromVault ? (r.vault?.spendable ?? null) : null;
  const collateral = (x: boolean) =>
    assetAmount(
      { asset: loan.collateralAsset, assetType: loan.collateralAssetType, amount: loan.collateralAmount, tokenId: loan.collateralTokenId, quantity: loan.collateralQuantity },
      meta,
      format,
      x,
    );

  const rows: Receipt['rows'] = [
    { label: text('repay.rowNow'), value: { kind: 'amount', asset, amount: r.payoff.now }, binding: true, movesOut: true },
    { label: format('repay.rowBy', { time: by }), value: { kind: 'amount', asset, amount: r.payoff.atBy }, binding: true, movesOut: true },
    { label: text('repay.rowPrincipal'), value: { kind: 'amount', asset, amount: loan.principal }, binding: false },
    // A difference from the protocol payoff, which may include a late fee.
    // Never label the entire difference as interest or add it to the total.
    ...(r.payoff.now > loan.principal ? [{
      label: text('repay.abovePrincipal'),
      value: { kind: 'amount' as const, asset, amount: r.payoff.now - loan.principal },
      binding: false,
    }] : []),
    {
      label: text('repay.rowInterest'),
      value: { kind: 'text', text: text(loan.useFullTermInterest ? 'repay.interestFull' : 'repay.interestProRata') },
      binding: false,
    },
    {
      label: text('repay.rowCollateral'),
      value: textValue(figured((x) => format('repay.collateralTo', { amount: collateral(x), id: borrowerToken }))),
      binding: true,
    },
    { label: text('repay.rowLender'), value: { kind: 'text', text: text('repay.lenderGets') }, binding: false },
    ...(fromVault
      ? [
          { label: text('vaultPay.rowSource'), value: { kind: 'text' as const, text: text('vaultPay.sourceVault') }, binding: true },
          ...(spendable !== null ? [{ label: text('vaultPay.rowSpendable'), value: { kind: 'amount' as const, asset, amount: spendable }, binding: false }] : []),
        ]
      : [
          { label: text('repay.rowBalance'), value: { kind: 'amount' as const, asset, amount: r.balance }, binding: false },
          {
            label: text('repay.rowApproval'),
            value: {
              kind: 'text' as const,
              text: approvalRowText({ allowance: r.allowance, steps: r.approvalSteps, cap: r.payoff.atBy }, asset, meta, copy),
            },
            binding: false,
            movesOut: r.approvalSteps > 0,
          },
        ]),
  ];

  const consequences = [
    text(loan.useFullTermInterest ? 'repay.loseFull' : 'repay.loseGrows'),
    ...lateConfirmationLines({ capped: r.capped, time: by, totalNow: r.payoff.now, totalBy: r.payoff.atBy, fromVault }, copy),
    ...(fromVault ? [text('vaultPay.receiptNote')] : []),
    ...(!fromVault && r.approvalSteps > 0 ? [format('repay.losePutBack', { amount: allowanceFigure(r.allowance, asset, meta, copy) })] : []),
    // #3769: a payer who does not hold the borrower position is told who
    // gets the collateral back, by address, as read for this review (a
    // change before signing stops the flow: see `changedBetween`).
    ...(borrower
      ? []
      : r.borrowerHolder !== null
        ? [format('repay.loseThirdPartyHolder', { holder: r.borrowerHolder, id: borrowerToken })]
        : [format('repay.loseThirdParty', { id: borrowerToken })]),
    ...(r.repayWindow === 'waitsForPrice' ? [text('repay.waitsForPrice')] : []),
    ...(r.repayWindow === 'fullOnly' ? [text('repay.fullOnly')] : []),
    ...(loan.status === STATUS_FALLBACK_PENDING ? [text('repay.cure')] : []),
    ...(orderHold(r) === 'taken-down' ? [text('repay.orderTakenDown')] : []),
    ...(r.refinance === null ? [text('repay.refinanceUnread')] : r.refinance.live ? [format('repay.refinanceStays', { id: r.refinance.offerId.toString() })] : []),
    ...(!fromVault && r.balance >= r.payoff.now && r.balance < r.payoff.atBy ? [figured((x) => format('repay.loseBalance', { amount: tokenAmount(r.balance, asset, meta, format, x) }))] : []),
    ...(spendable !== null && spendable >= r.payoff.now && spendable < r.payoff.atBy
      ? [figured((x) => format('vaultPay.loseBalance', { amount: tokenAmount(spendable, asset, meta, format, x) }))]
      : []),
  ];

  return {
    title: format('repay.title', { id: r.loanId.toString() }),
    rows,
    consequences,
    prompts: promptCount(r),
    afterPrompts: putBackPromptCount(r),
    readAt: r.readAt,
  };
}
