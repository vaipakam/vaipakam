/**
 * #3761 — the "Borrow now" review as a receipt: every fill the call opens in
 * this block, each at its own source's rate, labelled as what this block
 * gives; the approval for exactly the wallet's part, naming the contract it
 * is given to; and the #3763 statement of what each loan is, in its
 * non-renewing variant (renewal is not built).
 */
import type { CopyAccess } from '../copy/useCopy';
import { figured, textValue, type Receipt, type ReceiptRow, type ReceiptText } from '../receipt/types';
import { assetName, exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { loanRiskKey } from '../risk/keyRisks';
import { formatBps } from '../ui/format';
import { lifFeeOf, lifRateText } from '../offers/initiationFee';
import { stampRows } from '../risk/openingStamp';
import { interestAtDue } from '../offers/model';
import { allInRow } from '../offers/allInRow';
import { collateralCeiling, combinedPlan, coverage, planOf, restOf, signedTotals, walletDrawCeiling, type BorrowNowReview } from './borrowNow';
import type { SignedSource } from './signedSources';

type Hex = `0x${string}`;

/** Why the review cannot be signed as it reads, if it cannot. */
export function borrowNowBlocker(r: BorrowNowReview, meta: TokenMetaMap | null, copy: CopyAccess): string | null {
  const { text, format } = copy;
  const s = r.state;
  switch (s.kind) {
    case 'plan':
      return null;
    case 'market-off':
      return text('borrowNow.stateMarketOff');
    case 'no-source':
      return text('borrowNow.stateNoSource');
    case 'none-found':
      return text('borrowNow.stateNoneFound');
    case 'short-collateral':
      return format('borrowNow.stateShort', { have: tokenAmount(s.have, r.terms.collateral, meta, format), need: tokenAmount(s.need, r.terms.collateral, meta, format) });
    case 'needs-approval':
      return format('borrowNow.stateNeedsApproval', { amount: exactTokenAmount(r.walletPart, r.terms.collateral, meta, format) });
    case 'refused':
      return format('borrowNow.stateRefused', { reason: s.reason });
  }
}

/** The receipt; `diamond` is the contract the approval is given to. */
export function borrowNowReceipt(r: BorrowNowReview, diamond: Hex, meta: TokenMetaMap | null, copy: CopyAccess): Receipt {
  const { text, format } = copy;
  const t = r.terms;
  const lend = assetName(t.lending, meta);
  const coll = assetName(t.collateral, meta);
  const amt = (asset: Hex, v: bigint, exact: boolean) => (exact ? exactTokenAmount(v, asset, meta, format) : tokenAmount(v, asset, meta, format));
  const plan = planOf(r);
  // #4786 — the whole borrow: the signed orders taken whole, then the
  // instant market's fills. The instant figures (least, rest) are the
  // instant borrow's own, on what the signed fills leave it.
  const whole = combinedPlan(r);
  const signedFills: readonly SignedSource[] = r.signedFills ?? [];
  const it = r.instantTerms ?? t;
  const signedFee = (s: SignedSource, lif: NonNullable<BorrowNowReview['lif']>) => s.fee ?? lifFeeOf(s.amount, lif, t.termDays);

  const rows: ReceiptRow[] = [
    { label: text('borrowNow.rowWhat'), value: { kind: 'text', text: format('borrowNow.whatValue', { lend, coll }) }, binding: true },
    { label: text('borrowNow.rowAsked'), value: { kind: 'amount', asset: t.lending, amount: t.amount }, binding: false },
    whole === null
      ? { label: text('borrowNow.rowGives'), value: { kind: 'unknown', why: borrowNowBlocker(r, meta, copy) ?? text('flow.reading') }, binding: false }
      : { label: text('borrowNow.rowGives'), value: { kind: 'amount', asset: t.lending, amount: whole.total }, binding: false },
  ];
  rows.push(...signedStateRows(r, meta, copy));
  if (plan !== null && whole !== null) {
    // A signed order is taken whole on its signed terms: its row binds.
    signedFills.forEach((f, i) => {
      const line = figured((exact) =>
        format('borrowNow.loanSigned', { amount: amt(t.lending, f.amount, exact), rate: formatBps(f.rateBps), collateral: amt(t.collateral, f.collateral, exact) }),
      );
      rows.push({ label: format('borrowNow.rowLoan', { n: String(i + 1) }), value: textValue(line), binding: true });
    });
    const first = signedFills.length;
    plan.fills.forEach((f, i) => {
      const line = figured((exact) =>
        format(f.source.kind === 0 ? 'borrowNow.loanSlot' : 'borrowNow.loanOffer', {
          amount: amt(t.lending, f.amount, exact),
          rate: formatBps(f.rateBps),
          id: f.source.offerId.toString(),
          collateral: amt(t.collateral, f.collateral, exact),
        }),
      );
      // What this block gives, per source: the call binds the least it
      // borrows and the highest rate, not these parts.
      rows.push({ label: format('borrowNow.rowLoan', { n: String(first + i + 1) }), value: textValue(line), binding: false });
    });
    rows.push({ label: text('borrowNow.rowLeast'), value: { kind: 'amount', asset: t.lending, amount: whole.total }, binding: true });
    rows.push({ label: text('borrowNow.rowMaxRate'), value: { kind: 'text', text: format('borrowNow.maxRateValue', { rate: formatBps(t.maxRateBps) }) }, binding: true });
    // The fee each loan's own amount pays, at the list rate for the term
    // (rounded down per loan, as charged); a discount can only lower it.
    if (r.lif === null) {
      rows.push({ label: text('borrowNow.rowFee'), value: { kind: 'unknown', why: text('borrowNow.feeUnknown') }, binding: false });
      rows.push({ label: text('borrowNow.rowNet'), value: { kind: 'unknown', why: text('borrowNow.netUnknown') }, binding: false });
    } else {
      const lif = r.lif;
      const fee =
        plan.fills.reduce((sum, f) => sum + lifFeeOf(f.amount, lif, t.termDays), 0n) + signedFills.reduce((sum, f) => sum + signedFee(f, lif), 0n);
      rows.push({
        label: text('borrowNow.rowFee'),
        value: textValue(
          figured((exact) => format('borrowNow.feeValue', { amount: amt(t.lending, fee, exact), rate: lifRateText(lif, t.termDays), days: String(t.termDays) })),
        ),
        binding: false,
      });
      rows.push({ label: text('borrowNow.rowNet'), value: { kind: 'amount', asset: t.lending, amount: whole.total - fee }, binding: false });
    }
    // #4444 — each loan's cost in all, as one yearly figure: its own amount,
    // its source's rate and the list fee for its amount (a discount can only
    // lower it). Every instant-market loan charges interest by time.
    const lif = r.lif;
    signedFills.forEach((f, i) => {
      rows.push(
        allInRow(
          {
            amount: f.amount,
            interest: interestAtDue(f.amount, f.rateBps, BigInt(t.termDays)),
            fee: lif === null ? f.fee : signedFee(f, lif),
            termDays: BigInt(t.termDays),
            rateBps: f.rateBps,
            feeBasis: 'list',
            proRata: true,
            partialRepay: t.allowsPartialRepay,
            label: format('allIn.rowLoan', { n: String(i + 1) }),
          },
          (v, exact) => amt(t.lending, v, exact),
          copy,
        ),
      );
    });
    plan.fills.forEach((f, i) => {
      rows.push(
        allInRow(
          {
            amount: f.amount,
            interest: interestAtDue(f.amount, f.rateBps, BigInt(t.termDays)),
            fee: lif === null ? null : lifFeeOf(f.amount, lif, t.termDays),
            termDays: BigInt(t.termDays),
            rateBps: f.rateBps,
            feeBasis: 'list',
            proRata: true,
            partialRepay: t.allowsPartialRepay,
            label: format('allIn.rowLoan', { n: String(first + i + 1) }),
          },
          (v, exact) => amt(t.lending, v, exact),
          copy,
        ),
      );
    });
    // What this block's fills lock; more may be ready when it confirms, and
    // the call can then lock up to all the collateral offered.
    rows.push({ label: text('borrowNow.rowLocked'), value: { kind: 'amount', asset: t.collateral, amount: whole.collateralLocked }, binding: false });
    rows.push({ label: text('borrowNow.rowLockedMost'), value: { kind: 'amount', asset: t.collateral, amount: collateralCeiling(r) }, binding: true });
    if (coverage(whole, t.amount) === 'part') {
      const rest = restOf(it, plan);
      rows.push({
        label: text('borrowNow.rowRest'),
        value: textValue(figured((exact) => format('borrowNow.restValue', { amount: amt(t.lending, rest.amount, exact) }))),
        binding: false,
      });
    }
  }
  // The planned wallet part is an estimate; the binding figure is the
  // ceiling the call can draw (walletDrawCeiling).
  const walletMost = walletDrawCeiling(r);
  if (r.walletPart > 0n) rows.push({ label: text('borrowNow.rowFromWallet'), value: { kind: 'amount', asset: t.collateral, amount: r.walletPart }, binding: false });
  if (walletMost > 0n) rows.push({ label: text('borrowNow.rowWalletMost'), value: { kind: 'amount', asset: t.collateral, amount: walletMost }, binding: true, movesOut: true });
  rows.push(
    r.approvalSteps > 0
      ? {
          label: text('borrowNow.rowApproval'),
          value: textValue(figured((exact) => format('borrowNow.approvalValue', { amount: amt(t.collateral, r.walletPart, exact), spender: diamond }))),
          binding: true,
          movesOut: true,
        }
      : { label: text('borrowNow.rowApproval'), value: { kind: 'text', text: text('borrowNow.approvalNone') }, binding: false },
  );
  rows.push(
    { label: text('borrowNow.rowTerm'), value: { kind: 'text', text: format('borrowNow.termValue', { days: String(t.termDays) }) }, binding: true },
    { label: text('borrowNow.rowInterest'), value: { kind: 'text', text: text('borrowNow.interestValue') }, binding: true },
    { label: text('borrowNow.rowPartial'), value: { kind: 'text', text: text(t.allowsPartialRepay ? 'borrowNow.partialYes' : 'borrowNow.partialNo') }, binding: true },
    ...(r.grouping === null || r.grouping === undefined
      ? []
      : [{ label: text('borrowNow.rowGrouping'), value: { kind: 'text' as const, text: text(GROUPING_KEY[r.grouping]) }, binding: false }]),
    // #4475 — each loan the borrow opens records the stamp read for its
    // collateral; the rows say whether it is ever liquidated on, which
    // depends on the lent asset being priced too.
    ...stampRows(r, copy),
  );

  const consequences: ReceiptText[] = [
    text('borrowNow.loseBlock'),
    text('borrowNow.loseMore'),
    ...(r.searchComplete ? [] : [text('borrowNow.loseSearchBounded')]),
    ...(signedFills.length > 0 ? [text('borrowNow.loseSignedWhole')] : []),
    text('borrowNow.loseFee'),
    text('borrowNow.loseCollateral'),
  ];
  const sections = [{ title: text('borrowNow.statementTitle'), body: [format('borrowNow.statement', { days: String(t.termDays) }), text('borrowNow.statementEach')] }];
  return {
    title: text('borrowNow.title'),
    rows,
    consequences,
    ifWrong: text(loanRiskKey('borrower', 'unknown')),
    sections,
    // The approval, the borrower's terms for each signed order, the send.
    prompts: r.approvalSteps + signedFills.length + 1,
    readAt: r.readAt,
  };
}

const GROUPING_KEY = {
  'in-transaction': 'borrowNow.groupInTx',
  'gather-after': 'borrowNow.groupGatherAfter',
  separate: 'borrowNow.groupSeparate',
} as const;

const WHY_KEY = { route: 'borrowNow.signedWhyRoute', 'no-index': 'borrowNow.signedWhyNoIndex', book: 'borrowNow.signedWhyBook' } as const;

/** #4786 — what the review knows of the signed lender orders: that this
 *  site does not use them, when its switch is off; why none is used when they were not read; otherwise
 *  how many are taken whole, how many were not checked and whether the book
 *  answered in part. */
function signedStateRows(r: BorrowNowReview, meta: TokenMetaMap | null, copy: CopyAccess): ReceiptRow[] {
  const { text, format } = copy;
  const s = r.signed;
  if (s === undefined) return [];
  const label = text('borrowNow.rowSigned');
  if (s.kind === 'off') return [{ label, value: { kind: 'text', text: text('borrowNow.signedOff') }, binding: false }];
  if (s.kind === 'unread') return [{ label, value: { kind: 'unknown', why: format('borrowNow.signedUnread', { why: text(WHY_KEY[s.why]) }) }, binding: false }];
  const fills = r.signedFills ?? [];
  const totals = signedTotals(r);
  const rows: ReceiptRow[] = [
    {
      label,
      value:
        fills.length === 0
          ? { kind: 'text', text: text('borrowNow.signedNone') }
          : textValue(figured((exact) => format('borrowNow.signedUsed', { count: String(fills.length), amount: exact ? exactTokenAmount(totals.amount, r.terms.lending, meta, format) : tokenAmount(totals.amount, r.terms.lending, meta, format) }))),
      binding: false,
    },
  ];
  if (s.left > 0) rows.push({ label, value: { kind: 'text', text: format('borrowNow.signedLeft', { count: String(s.left) }) }, binding: false });
  if (s.bookPartial) rows.push({ label, value: { kind: 'text', text: text('borrowNow.signedPartial') }, binding: false });
  return rows;
}
