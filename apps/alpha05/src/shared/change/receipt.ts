/**
 * #4192 — the receipt of a step on a loan's agreed change of terms, and the
 * finish card read from the transaction's own events. The rows put the loan
 * as it is beside the loan as it would be, then name every part that leaves
 * the borrower's vault and what the lender's side receives of it.
 */
import { parseEventLogs, type Abi, type Log } from 'viem';
import { AutoExtendChargeFacetABI, LoanChangeFacetABI, LoanTermsFacetABI } from '@vaipakam/contracts/abis';
import type { CopyAccess } from '../copy/useCopy';
import { figured, textValue, type Receipt, type ReceiptRow, type ReceiptText } from '../receipt/types';
import { missing, type LegOutcome } from '../tx/outcome';
import { formatBps, formatScaled, formatUtc } from '../ui/format';
import { otherSide, payableNow, standsOpen } from './read';
import { ceilingOf, changesNow, type ChangeReview } from './review';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;
/** A figure in the loan's asset, short or with every digit. */
export type Amount = (v: bigint, exact?: boolean) => string;

export const changePrompts = (r: Pick<ChangeReview, 'step'>): number => (r.step.action === 'agree' ? 2 : 1);

/** The terms in one line: the rate and the days added. */
export function termsLine(t: { rateBps: bigint; addedDays: bigint }, copy: Copy): string {
  const rate = formatBps(t.rateBps);
  return t.addedDays === 0n ? copy.format('changeTerms.termsRateOnly', { rate }) : copy.format('changeTerms.terms', { rate, days: t.addedDays.toString() });
}

export function changeReceipt(r: ChangeReview, amount: Amount, copy: Copy): Receipt {
  const { text, format } = copy;
  const s = r.step;
  const rows: ReceiptRow[] = [];
  const consequences: ReceiptText[] = [];
  const row = (label: string, value: ReceiptText, binding = true, extra: Partial<ReceiptRow> = {}) => rows.push({ label, value: textValue(value), binding, ...extra });
  const unknown = (label: string) => rows.push({ label, value: { kind: 'unknown', why: text('receipt.unknown') }, binding: true });
  const title = format(s.action === 'agree' ? 'changeTerms.titleAgree' : s.action === 'run' ? 'changeTerms.titleRun' : 'changeTerms.titleWithdraw', { id: r.loanId.toString() });
  row(text('changeTerms.rowSide'), text(s.side === 'lender' ? 'changeTerms.sideLender' : 'changeTerms.sideBorrower'));

  if (s.action === 'withdraw') {
    if (r.terms === null) unknown(text('changeTerms.rowTakenBack'));
    else row(text('changeTerms.rowTakenBack'), termsLine(r.terms, copy));
    consequences.push(text('changeTerms.withdrawEffect'));
    if (standsOpen(r.agreements[otherSide(s.side)])) consequences.push(text('changeTerms.withdrawOther'));
    return { title, rows, consequences, prompts: 1, readAt: r.readAt };
  }

  const p = r.preview;
  if (p === null || r.terms === null) {
    unknown(text('changeTerms.rowRate'));
    return { title, rows, consequences, prompts: changePrompts(r), readAt: r.readAt };
  }
  const arrow = (from: string, to: string) => (from === to ? format('changeTerms.stays', { value: to }) : format('changeTerms.fromTo', { from, to }));
  const money = (v: bigint) => figured((x) => amount(v, x));
  row(text('changeTerms.rowRate'), arrow(format('changeTerms.rate', { rate: formatBps(r.loan.interestRateBps) }), format('changeTerms.rate', { rate: formatBps(r.terms.rateBps) })));
  row(text('changeTerms.rowDue'), arrow(formatUtc(p.dueBefore), formatUtc(p.dueAfter)));
  row(text('changeTerms.rowGrace'), arrow(formatUtc(p.graceEndBefore), formatUtc(p.graceEndAfter)));
  // Past the due date the protocol answers with what is owed now. The new due
  // date always lies ahead: a change that leaves the loan late is refused.
  row(text(p.dueBefore < r.now ? 'changeTerms.rowOwedNow' : 'changeTerms.rowOwedBefore'), money(p.owedAtDueBefore), false);
  row(text('changeTerms.rowOwedAfter'), money(p.owedAtDueAfter), false);

  const mine = s.side === 'borrower';
  const out = mine ? { movesOut: true } : {};
  row(text('changeTerms.rowInterest'), money(p.interest), true, out);
  if (p.lateFee > 0n) row(text('changeTerms.rowLateFee'), money(p.lateFee), true, out);
  if (r.terms.addedDays > 0n) row(text('changeTerms.rowOpeningFee'), money(p.openingFee), true, out);
  row(text(mine ? 'changeTerms.rowTotalYou' : 'changeTerms.rowTotalOther'), money(p.total), true, out);
  if (mine) {
    const max = ceilingOf(r);
    if (max !== null) row(text('changeTerms.rowMax'), money(max));
    row(
      text('changeTerms.rowPaysFrom'),
      figured((x) =>
        p.freeOpens.kind === 'now'
          ? format('changeTerms.paysFrom', { reserve: amount(p.reserve, x), free: amount(p.free, x) })
          : p.freeOpens.kind === 'at'
            ? format('changeTerms.paysFromLater', { reserve: amount(p.reserve, x), free: amount(p.free, x), time: formatUtc(p.freeOpens.time) })
            : format('changeTerms.paysFromLocked', { reserve: amount(p.reserve, x), free: amount(p.free, x) }),
      ),
      false,
    );
  } else {
    row(text('changeTerms.rowYouGet'), money(p.lenderShare - p.earlierSellersShare), true, { note: text('changeTerms.shareNote') });
    if (p.earlierSellersShare > 0n) row(text('changeTerms.rowSellersGet'), money(p.earlierSellersShare));
  }
  if (r.health !== null) row(text('changeTerms.rowHealth'), format('changeTerms.health', { value: formatScaled(r.health) }), false);

  const now = changesNow(r);
  if (s.action === 'agree') {
    const wait = p.wait[s.side];
    row(text('changeTerms.rowCounts'), wait === 0n ? text('changeTerms.countsNow') : format('changeTerms.countsFrom', { time: formatUtc(r.now + wait) }));
    row(text('changeTerms.rowUntil'), formatUtc(s.until));
    row(text('changeTerms.rowEffect'), text(now === null ? 'changeTerms.effectUnknown' : now ? 'changeTerms.effectNow' : 'changeTerms.effectRecords'));
    if (now !== true) {
      consequences.push(text('changeTerms.otherCompletes'));
      if (mine) consequences.push(text('changeTerms.interestGrows'));
      if (mine && payableNow(p, r.now) < p.total) consequences.push(figured((x) => format('changeTerms.keepFunds', { total: amount(p.total, x) })));
      consequences.push(text('changeTerms.endsItself'));
    }
    if (standsOpen(r.agreements[s.side])) consequences.push(text('changeTerms.replaces'));
  } else {
    row(text('changeTerms.rowEffect'), text('changeTerms.effectNow'));
  }
  if (now !== false) consequences.push(text('changeTerms.final'));
  if (!mine) {
    if (r.terms.rateBps < r.loan.interestRateBps) consequences.push(text('changeTerms.lenderLessInterest'));
    if (r.terms.addedDays > 0n) consequences.push(text('changeTerms.lenderLater'));
  } else if (r.terms.rateBps > r.loan.interestRateBps || p.owedAtDueAfter > p.owedAtDueBefore) consequences.push(text('changeTerms.borrowerOwesMore'));
  return { title, rows, consequences, prompts: changePrompts(r), readAt: r.readAt };
}

const EVENTS = [...(LoanTermsFacetABI as Abi), ...(LoanChangeFacetABI as Abi), ...(AutoExtendChargeFacetABI as Abi)].filter((e) => e.type === 'event') as Abi;

interface Read {
  eventName: string;
  args: Record<string, unknown>;
}

function eventsOf(logs: readonly Log[], diamond: Hex, loanId: bigint): Read[] {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  return (parseEventLogs({ abi: EVENTS, logs: own as Log[], strict: true }) as unknown as Read[]).filter((e) => e.args.loanId === loanId);
}

/** RB-CONFIDENCE — what the step did, from the protocol's own record of it. */
export function measureChange(r: ChangeReview, logs: readonly Log[], diamond: Hex, amount: Amount, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const s = r.step;
  const all = eventsOf(logs, diamond, r.loanId);
  const lenderSide = s.side === 'lender';
  const find = (name: string, side = false) => all.find((e) => e.eventName === name && (!side || e.args.lenderSide === lenderSide))?.args;
  if (s.action === 'withdraw') {
    const label = text('changeTerms.legTakenBack');
    return [find('LoanChangeWithdrawn', true) ? { status: 'done', label } : missing(label, text('changeTerms.notRecorded'))];
  }
  const legs: LegOutcome[] = [];
  const changed = find('LoanTermsChanged');
  if (s.action === 'agree') {
    const agreed = find('LoanChangeAgreed', true);
    const label = text('changeTerms.legAgreed');
    if (!agreed) return [missing(label, text('changeTerms.notRecorded'))];
    legs.push({ status: 'done', label });
    if (!changed) {
      legs.push({ status: 'done', label: format('changeTerms.legStands', { from: formatUtc(agreed.countsFrom as bigint), until: formatUtc(agreed.until as bigint) }) });
      return legs;
    }
  }
  if (!changed) return [missing(text('changeTerms.legChangedPlain'), text('changeTerms.notRecorded'))];
  legs.push({
    status: 'done',
    label: format('changeTerms.legChanged', { terms: termsLine({ rateBps: changed.newRateBps as bigint, addedDays: (changed.newDurationDays as bigint) - (changed.oldDurationDays as bigint) }, copy) }),
  });
  const drawn = find('ExtendChargeDrawn');
  if (drawn) legs.push({ status: 'done', label: format('changeTerms.legPaid', { total: amount((drawn.fromReserve as bigint) + (drawn.fromFree as bigint)), reserve: amount(drawn.fromReserve as bigint), free: amount(drawn.fromFree as bigint) }) });
  return legs;
}
