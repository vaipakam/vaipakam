/**
 * #4436 — one "Lend now" pick funded from the lender's lending balance,
 * through one of the lender's own Auto-lend slots (`matchIntent`, sent by
 * the lender's own wallet as the solver of its own fill). The review is the
 * protocol's own preview of that fill (`previewIntent`) at one block; the
 * fill is sent only after a dry run as the signer passes; the outcome is the
 * loan the transaction's own logs record.
 *
 * Nothing leaves the wallet: the money is the lending balance the slot
 * lends from, already in the lender's vault, so no approval is asked.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { LoanFacetABI, OfferMatchIntentFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { resolveTermAt, type TermResolvedOffer } from '../offers/acceptTerms';
import type { IntentSummary } from '../offers/intents';
import { requireSingle } from '../offers/offerCollateral';
import { interestAtDue, refinancePayoff, BPS } from '../offers/model';
import { readOfferListing, type OfferListing } from '../offers/offerListing';
import { readOffer, readTreasuryFeeBps } from '../offers/reads';
import { readOpeningClass, type AssetClass } from '../offers/assets';
import { INTENT_VIEW } from '../autolend/autoLend';
import type { MyAutoLend } from '../autolend/myAutoLend';
import { MY_AUTOLEND_LIMIT } from '../autolend/myAutoLend';
import { fillFor, intentRefusalText, previewSlotFill, riskBlockText, verdictOk, type IntentVerdict } from '../autolend/whyIntent';
import { refusalText } from '../desk/matchBand';
import { figured, type Receipt, type ReceiptRow, type ReceiptText } from '../receipt/types';
import { loanRiskKey, settlementOf } from '../risk/keyRisks';
import { formatBps } from '../ui/format';
import { missing, type LegOutcome } from '../tx/outcome';
import { lenderTermConsequences, lenderTermRows } from '../accept/lenderReceipt';
import { lifFeeOf, readLifTerms, sameLifTerms, type LifTerms } from '../offers/initiationFee';
import { readRefinanceCover, refinanceCoverRows, type RefinanceCover } from '../offers/refinanceCover';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export const MATCH_INTENT = OfferMatchIntentFacetABI as Abi;
const LOAN = LoanFacetABI as Abi;

/** A slot fill as the review shows it, read at one block. */
export interface SlotFillReview {
  /** The wallet and network it was read under (`reviewIdentity`). */
  identity: string;
  offerId: bigint;
  /** The request, its term resolved at this read's block time (#4734): a
   *  due-by request's whole days left to its date then, which every figure
   *  and the re-check compare, never a term worked out again later at the
   *  device's clock (Codex #4884 r6). */
  offer: TermResolvedOffer;
  /** The setting, as the protocol lists it at the read; null when it is no
   *  longer listed (stopped, or past what one read covers). */
  slot: IntentSummary | null;
  collateral: Hex;
  slotNo: number;
  /** The amount asked of the protocol (`fillFor`). */
  fill: bigint;
  /** The protocol's preview of the fill; null when it gave no answer. */
  verdict: IntentVerdict | null;
  /** The protocol's share of the interest under today's setting; null when
   *  unread. */
  treasuryFeeBps: bigint | null;
  /** The loan initiation fee rule in force, the fill's opening fee before
   *  any discount the borrower holds; null when unread. */
  lif: LifTerms | null;
  classes: readonly [AssetClass, AssetClass] | null;
  /** For a refinance request, the old loan's payoff and the borrower's
   *  payoff permission at the same block; null for any other request.
   *  Shown, never compared in a re-check (`refinanceCover.ts`). */
  refinanceCover: RefinanceCover | null;
  /** Where a sale listing of the collateral posted on the request stands. */
  offerListing: OfferListing;
  block: bigint;
  readAt: number;
}

/** The setting's verdict in words: the first refusal the preview names. */
export function slotVerdictText(v: IntentVerdict | null, copy: Copy): string | null {
  if (v === null) return copy.text('lendNow.slotUnanswered');
  if (verdictOk(v)) return null;
  if (v.intentError !== 0) return intentRefusalText(v.intentError, copy, v.refusal);
  if (v.matchError !== 0) return refusalText(v.matchError, copy);
  return riskBlockText(v.riskBlock, copy);
}

export async function readSlotFillReview(own: OwnStateClient, diamond: Hex, offerId: bigint, collateral: Hex, slotNo: number, identity: string): Promise<SlotFillReview> {
  const account = own.account;
  const { value } = await own.read(async (c: PublicClient) => {
    const block = await c.getBlock({ blockTag: 'latest' });
    const b = { blockNumber: block.number };
    const [offer, listed, fee, lif] = await Promise.all([
      readOffer(c, diamond, offerId, b).then(requireSingle),
      c.readContract({ address: diamond, abi: INTENT_VIEW, functionName: 'getLenderIntentsByOwner', args: [account, 0n, BigInt(MY_AUTOLEND_LIMIT)], ...b }) as Promise<
        readonly [readonly MyAutoLend[], bigint]
      >,
      readTreasuryFeeBps(c, diamond).catch(() => null),
      readLifTerms(c, diamond).catch(() => null),
    ]);
    const row = listed[0].find(
      (r) => r.active && r.intent.slot === slotNo && r.intent.collateralAsset.toLowerCase() === collateral.toLowerCase() && r.intent.lendingAsset.toLowerCase() === offer.lendingAsset.toLowerCase(),
    );
    const slot = row?.intent ?? null;
    const fill = slot ? fillFor(offer, slot) : 0n;
    const oldLoan = refinancePayoff(offer);
    const [verdict, classes, refinanceCover, offerListing] = await Promise.all([
      slot ? previewSlotFill(c, diamond, account, account, slot, offerId, fill, b).catch(() => null) : Promise.resolve(null),
      Promise.all([readOpeningClass(c, diamond, offer.lendingAsset, b), readOpeningClass(c, diamond, offer.collateralAsset, b)]).then(
        (r) => r as readonly [AssetClass, AssetClass],
        () => null,
      ),
      oldLoan === null ? Promise.resolve(null) : readRefinanceCover(c, diamond, oldLoan, offerId, block.number),
      readOfferListing(c, diamond, offer, block.number),
    ]);
    return { offer: resolveTermAt(offer, block.timestamp), slot, fill, verdict, fee, lif, classes, refinanceCover, offerListing, block: block.number };
  });
  return {
    identity,
    offerId,
    offer: value.offer,
    slot: value.slot,
    collateral,
    slotNo,
    fill: value.fill,
    verdict: value.verdict,
    treasuryFeeBps: value.fee,
    lif: value.lif,
    classes: value.classes,
    refinanceCover: value.refinanceCover,
    offerListing: value.offerListing,
    block: value.block,
    readAt: Date.now(),
  };
}

/** What blocks the fill now, in words; empty when nothing does. */
export function slotFillBlockers(r: SlotFillReview, copy: Copy): string[] {
  if (r.slot === null) return [copy.text('lendNow.slotGone')];
  const why = slotVerdictText(r.verdict, copy);
  return why === null ? [] : [why];
}

/** What moved between two reads of one fill that the reader confirmed, in
 *  words; null when nothing did. */
export function slotFillChanged(a: SlotFillReview, b: SlotFillReview, copy: Copy): string | null {
  // The collateral the fill locks, including a move to or from unread: the
  // protocol works it out from live prices and the slot's current limit
  // (`LibIntentFill.admitFill`), so the figure the review showed can move
  // while the amount, rate and verdict stay the same.
  return slotFillTermsChanged(a, b, copy) ?? (lockedCollateral(a) !== lockedCollateral(b) ? copy.text('lendNow.changedCollateral') : null);
}

/** The same without the collateral, which moves with every price: the open
 *  review restates it, and only the check at Confirm compares it. */
export function slotFillTermsChanged(a: SlotFillReview, b: SlotFillReview, copy: Copy): string | null {
  if (a.fill !== b.fill) return copy.text('lendNow.changedAmount');
  const ra = a.verdict?.matchRateBps ?? null;
  const rb = b.verdict?.matchRateBps ?? null;
  if (ra !== rb) return copy.text('lendNow.changedRate');
  const oa = a.verdict !== null && verdictOk(a.verdict);
  const ob = b.verdict !== null && verdictOk(b.verdict);
  if (oa !== ob) return copy.text('lendNow.changedVerdict');
  // Whether the fill spends one of the slot owner's priority credits: the
  // review states it, so a change is never signed over unseen.
  if ((a.verdict?.spendsPriorityCredit ?? false) !== (b.verdict?.spendsPriorityCredit ?? false)) return copy.text('lendNow.changedCredit');
  // The protocol's share, including a move to or from unread: the review
  // states it, so a change the reader did not see is never signed over.
  if (a.treasuryFeeBps !== b.treasuryFeeBps) return copy.text('lendNow.changedFee');
  if ((a.lif === null) !== (b.lif === null) || (a.lif !== null && b.lif !== null && !sameLifTerms(a.lif, b.lif))) return copy.text('lendNow.changedFee');
  if (lifecycleKey(a.offer) !== lifecycleKey(b.offer) || a.offerListing !== b.offerListing) return copy.text('lendNow.changedTerms');
  return null;
}

/** The collateral the review shows the fill locking, or null when the
 *  preview names none (the review then says it is worked out at the fill). */
function lockedCollateral(r: SlotFillReview): bigint | null {
  return r.verdict !== null && r.verdict.reqCollateral > 0n ? r.verdict.reqCollateral : null;
}

/** The request's terms the review states, as one comparable string. */
function lifecycleKey(o: TermResolvedOffer): string {
  return [
    o.durationDays,
    o.useFullTermInterest,
    o.allowsPartialRepay,
    o.periodicInterestCadence,
    o.allowsPrepayListing,
    o.allowsParallelSale,
    o.parallelSaleOrderHash,
    o.collateralAsset,
    o.collateralAssetType,
  ]
    .map(String)
    .join('|');
}

export interface SlotFillWords {
  amount: (asset: Hex, v: bigint, exact?: boolean) => string;
  symbol: (asset: Hex) => string;
}

export function slotFillReceipt(r: SlotFillReview, w: SlotFillWords, copy: Copy): Receipt {
  const { text, format } = copy;
  const o = r.offer;
  const lending = o.lendingAsset;
  const rows: ReceiptRow[] = [];
  const consequences: ReceiptText[] = [];
  const rate = r.verdict?.matchRateBps ?? null;
  rows.push({ label: text('lendNow.rowRequest'), value: { kind: 'text', text: format('lendNow.requestId', { id: r.offerId.toString() }) }, binding: true });
  rows.push({
    label: text('lendNow.rowFrom'),
    value: { kind: 'text', text: format('lendNow.fromSlot', { slot: String(r.slotNo + 1), coll: w.symbol(r.collateral) }) },
    binding: true,
  });
  rows.push({ label: text('lendNow.rowLent'), value: { kind: 'amount', asset: lending, amount: r.fill }, binding: true });
  // The opening fee comes out of the amount lent, under the protocol's rule
  // for the term; a discount the borrower holds can only lower it, so the
  // fee is stated as at most this and what reaches the borrower (or the old
  // loan's lender, on a refinance) as at least the rest.
  const payoff = refinancePayoff(o);
  const openFee = r.lif === null ? null : lifFeeOf(r.fill, r.lif, o.durationDays);
  rows.push({
    label: text('lendNow.rowOpeningFee'),
    value: openFee === null ? { kind: 'unknown', why: text('lendNow.openingFeeUnread') } : { kind: 'amount', asset: lending, amount: openFee },
    binding: false,
  });
  rows.push({
    label: payoff === null ? text('lendNow.rowBorrowerGets') : format('lendNow.rowPaysOff', { id: payoff.toString() }),
    value: openFee === null ? { kind: 'unknown', why: text('lendNow.openingFeeUnread') } : { kind: 'amount', asset: lending, amount: r.fill - openFee },
    binding: false,
  });
  // A refinance fill goes through only while the borrower's payoff
  // permission covers the rest of the old loan's payoff (§18.2 item 6).
  if (payoff !== null) {
    const cover: RefinanceCover = r.refinanceCover ?? { kind: 'unread' };
    // The fee may be lowered by a discount the borrower holds, so the net
    // principal is known only between the fill less the full fee and the
    // whole fill.
    const net = openFee === null ? null : { least: r.fill - openFee, most: r.fill };
    rows.push(...refinanceCoverRows(cover, payoff, lending, net, r.readAt / 1000, copy));
  }
  rows.push({
    label: text('lendNow.rowRate'),
    value: rate === null ? { kind: 'unknown', why: text('lendNow.slotUnanswered') } : { kind: 'text', text: format('lendNow.ratePct', { rate: formatBps(rate) }) },
    binding: true,
  });
  // A fill past the slot owner's fill capacity goes through only on one of
  // their priority credits, which it spends (`LibPriorityRouting.chargeFill`).
  if (r.verdict?.spendsPriorityCredit === true) {
    rows.push({ label: text('lendNow.rowCredit'), value: { kind: 'text', text: text('lendNow.spendsCredit') }, binding: true });
  }
  rows.push({ label: text('lendNow.rowTerm'), value: { kind: 'text', text: format('lendNow.termDays', { days: o.durationDays.toString() }) }, binding: true });
  // The request's lifecycle terms bind the loan the fill opens, as on a
  // wallet-funded accept: how interest is owed, its schedule, part
  // repayment and the rest, each stated even at its default.
  rows.push(...lenderTermRows(r, copy));
  // The collateral a part fill locks is the protocol's to work out at the
  // fill, in proportion to the amount; it is stated as such, never guessed.
  const locked = lockedCollateral(r);
  rows.push(
    locked === null
      ? { label: text('lendNow.rowCollateral'), value: { kind: 'unknown', why: format('lendNow.collateralAtFill', { coll: w.symbol(o.collateralAsset) }) }, binding: true }
      : { label: text('lendNow.rowCollateral'), value: { kind: 'amount', asset: o.collateralAsset, amount: locked }, binding: false, note: text('lendNow.collateralPreview') },
  );
  if (rate !== null) {
    const interest = interestAtDue(r.fill, rate, o.durationDays);
    const feeNote: ReceiptText =
      r.treasuryFeeBps === null
        ? text('lendNow.feeUnread')
        : figured((exact) => format('lendNow.feeNote', { fee: formatBps(r.treasuryFeeBps!), share: w.amount(lending, (interest * r.treasuryFeeBps!) / BPS, exact) }));
    rows.push({ label: text('lendNow.rowInterest'), value: { kind: 'amount', asset: lending, amount: interest }, binding: false, note: feeNote });
  }
  if (payoff !== null) consequences.push(format('lendNow.refinance', { loan: payoff.toString() }));
  consequences.push(...lenderTermConsequences(o, copy));
  consequences.push(text('lendNow.fromBalanceNote'));
  const settlement = r.classes === null ? 'unknown' : settlementOf(r.classes[0], r.classes[1]);
  return {
    title: format('lendNow.slotTitle', { id: r.offerId.toString() }),
    rows,
    consequences,
    ifWrong: text(loanRiskKey('lender', settlement)),
    prompts: 1,
    readAt: r.readAt,
  };
}

/** The loan the fill opened for the request's borrower, from the
 *  transaction's own logs; null when none is recorded. */
export function filledLoan(logs: readonly Log[], diamond: Hex, borrower: Hex): { loanId: bigint; principal: bigint } | null {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: LOAN, logs: [...own], eventName: 'LoanInitiated', strict: false }) as unknown as {
    args: { loanId?: bigint; borrower?: Hex; principal?: bigint };
  }[];
  const hit = events.find((e) => e.args.borrower?.toLowerCase() === borrower.toLowerCase() && e.args.loanId !== undefined);
  return hit ? { loanId: hit.args.loanId!, principal: hit.args.principal ?? 0n } : null;
}

/** The priority credit the fill spent on `loanId`, from the transaction's
 *  own logs (`IntentPriorityFill`, the authoritative record): the credits
 *  left after it, or null when none was spent. */
export function spentCredit(logs: readonly Log[], diamond: Hex, loanId: bigint): { left: bigint } | null {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: MATCH_INTENT, logs: [...own], eventName: 'IntentPriorityFill', strict: false }) as unknown as {
    args: { loanId?: bigint; creditsLeft?: bigint };
  }[];
  const hit = events.find((e) => e.args.loanId === loanId);
  return hit ? { left: hit.args.creditsLeft ?? 0n } : null;
}

export function measureSlotFill(r: SlotFillReview, logs: readonly Log[], diamond: Hex, w: SlotFillWords, copy: Copy): LegOutcome[] {
  const { format, text } = copy;
  const loan = filledLoan(logs, diamond, r.offer.creator);
  if (loan === null) return [missing(format('lendNow.legNoLoan', { id: r.offerId.toString() }), text('lendNow.noLoan'))];
  const label = format('lendNow.legLoan', { id: loan.loanId.toString(), amount: w.amount(r.offer.lendingAsset, loan.principal) });
  const legs: LegOutcome[] = [{ status: 'done', label }];
  const credit = spentCredit(logs, diamond, loan.loanId);
  if (credit !== null) legs.push({ status: 'done', label: format('lendNow.legCredit', { id: loan.loanId.toString(), left: credit.left.toString() }) });
  return legs;
}
