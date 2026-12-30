/**
 * #4192 — the review of one step on a loan's agreed change of terms: agreeing
 * to new terms as one side, completing a change both sides agreed to, or
 * taking an agreement back.
 *
 * Everything the review states is read at one block. The mark the agreement
 * names is the loan's own at that block, so a loan that moved since sends the
 * reader back to the review. The dry run runs the step itself, with the
 * signature assumed, and its own answer says whether agreeing makes the
 * change in the same transaction or only records the agreement.
 */
import type { Abi, PublicClient } from 'viem';
import { LOAN_CHANGE_MAX_STANDING_SECONDS, loanChangeArgs, type LoanChangeAgreement } from '@vaipakam/lib/loanChangeCommitment';
import { LoanFacetABI, RiskFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { SANCTIONED, refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { RATE_FAR_ERROR, readBandVerdict, readWindowAverages, WARN_FAR_ABOVE, WARN_FAR_BELOW } from '../offers/termAverage';
import { readLiveHolderOrNull } from '../positions/positionNft';
import type { LoanDetails } from '../positions/loanView';
import type { PostRateBand } from '../post/postReview';
import { assumedProof, assumeSignedOverride, type VaultProof } from '../post/vaultCommit';
import { answerOrNull } from '../reads/answer';
import { chainValidUntil } from '../tx/deadline';
import { askThrough } from '../tx/simulate';
import { formatUtc } from '../ui/format';
import { CHANGE_ABI, leastAddedDays, otherSide, payableNow, readAgreements, readChangePreview, readyToRun, sameTerms, standsOpen, type Agreements, type ChangePreview, type ChangeSide, type ChangeTerms, type SideAgreement } from './read';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const LOAN = LoanFacetABI as Abi;
const RISK = RiskFacetABI as Abi;
const DAY = 86_400n;

/** The step under review, with what the reader chose for it. */
export type ChangeStep =
  | ({ action: 'agree'; side: ChangeSide; maxPayment: bigint; until: bigint } & ChangeTerms)
  | { action: 'run'; side: ChangeSide }
  | { action: 'withdraw'; side: ChangeSide };

export interface ChangeReview {
  /** The wallet and network the review was read under (RB-REVIEW). */
  identity: string;
  loanId: bigint;
  step: ChangeStep;
  loan: LoanDetails;
  holders: Readonly<Record<ChangeSide, Hex | null>>;
  agreements: Agreements;
  /** The terms the step is about; null when there are none to read (nothing
   *  agreed to complete or take back). */
  terms: ChangeTerms | null;
  /** null for taking an agreement back, which changes nothing on the loan. */
  preview: ChangePreview | null;
  /** The new rate against the warning band; null when the rate stays. */
  band: PostRateBand | null;
  /** 1e18-scaled; null when it could not be read or the loan has none. */
  health: bigint | null;
  /** The chain's time at the block read. */
  now: bigint;
  /** The protocol's own run of the step: whether it leaves the loan with the
   *  new terms, its refusal, or that it could not be run. */
  dryRun: { kind: 'passes'; changes: boolean } | { kind: 'refused'; refusal: Refusal } | { kind: 'unreadable'; reason: string };
  readAt: number;
}

export const isFar = (r: Pick<ChangeReview, 'preview' | 'band'>): boolean => r.band !== null && r.preview !== null && (r.preview.rateWarnings & (WARN_FAR_ABOVE | WARN_FAR_BELOW)) !== 0;

/** The agreement `step` records, as it is signed and sent. */
export function agreementOf(r: Pick<ChangeReview, 'loanId' | 'step' | 'agreements' | 'preview' | 'band'>, farConfirmed: boolean): LoanChangeAgreement {
  const s = r.step;
  if (s.action !== 'agree') throw new Error('this step records no agreement');
  return {
    loanId: r.loanId,
    lenderSide: s.side === 'lender',
    rateBps: s.rateBps,
    addedDays: s.addedDays,
    loanMark: r.agreements.loanMark,
    until: s.until,
    // The lender's side pays nothing, and says so.
    maxPayment: s.side === 'lender' ? 0n : s.maxPayment,
    // Acknowledged only where the protocol asks for it and the reader said yes.
    rateFarFromAverageAcknowledged: isFar(r) && farConfirmed,
  };
}

/** The call a step sends. An agreement carries its owner's proof. */
export function changeCall(r: Pick<ChangeReview, 'loanId' | 'step' | 'agreements' | 'preview' | 'band'>, farConfirmed: boolean, proof: VaultProof | null) {
  switch (r.step.action) {
    case 'agree':
      if (proof === null) throw new Error('an agreement needs its proof');
      return { abi: CHANGE_ABI, functionName: 'agreeLoanChange' as const, args: [...loanChangeArgs(agreementOf(r, farConfirmed)), proof] as const };
    case 'run':
      return { abi: CHANGE_ABI, functionName: 'runLoanChange' as const, args: [r.loanId] as const };
    case 'withdraw':
      return { abi: CHANGE_ABI, functionName: 'withdrawLoanChange' as const, args: [r.loanId, r.step.side === 'lender'] as const };
  }
}

/** Whole days left to the new due date, a part day as a day: the term the
 *  protocol compares the new rate for. */
export function daysLeft(dueAfter: bigint, now: bigint): bigint {
  return dueAfter <= now ? 0n : (dueAfter - now + DAY - 1n) / DAY;
}

function termsOf(step: ChangeStep, a: Agreements): ChangeTerms | null {
  if (step.action === 'agree') return { rateBps: step.rateBps, addedDays: step.addedDays };
  const from = step.action === 'run' ? (a.borrower ?? a.lender) : a[step.side];
  return from === null ? null : { rateBps: from.rateBps, addedDays: from.addedDays };
}

export async function readChangeReview(own: OwnStateClient, diamond: Hex, loanId: bigint, step: ChangeStep, identity: string): Promise<ChangeReview> {
  const facts = await own
    .read(async (c: PublicClient) => {
      const block = await c.getBlock({ blockTag: 'latest' });
      const blockNumber = block.number;
      const [loan, agreements] = await Promise.all([
        c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [loanId], blockNumber }) as Promise<LoanDetails>,
        readAgreements(c, diamond, loanId, blockNumber),
      ]);
      const terms = termsOf(step, agreements);
      const [borrower, lender, health, preview] = await Promise.all([
        readLiveHolderOrNull(c, diamond, loan.borrowerTokenId, blockNumber),
        readLiveHolderOrNull(c, diamond, loan.lenderTokenId, blockNumber),
        answerOrNull(c.readContract({ address: diamond, abi: RISK, functionName: 'calculateHealthFactor', args: [loanId], blockNumber }) as Promise<bigint>),
        step.action === 'withdraw' || terms === null ? null : readChangePreview(c, diamond, loanId, terms, blockNumber),
      ]);
      return { loan, agreements, terms, holders: { borrower, lender }, health, preview, now: block.timestamp };
    })
    .then((x) => x.value);
  const { loan, terms, preview, now } = facts;
  const band = preview === null || terms === null || terms.rateBps === loan.interestRateBps ? null : await readBand(own, diamond, loan.principalAsset, terms.rateBps, daysLeft(preview.dueAfter, now));
  const base: ChangeReview = { identity, loanId, step, ...facts, band, dryRun: { kind: 'unreadable', reason: '' }, readAt: Date.now() };
  // The agreement is signed only at the send: the dry run assumes the
  // signature and the second confirmation, so every other check runs as it will.
  const dry = await askThrough(own, async (c) => {
    const proof = step.action === 'agree' ? assumedProof(await chainValidUntil(c, 'agreeLoanChange')) : null;
    const sim = await c.simulateContract({
      address: diamond,
      ...changeCall(base, true, proof),
      account: own.account,
      ...(proof === null ? {} : { stateOverride: assumeSignedOverride(own.account) }),
    } as never);
    return (sim as { result: unknown }).result;
  });
  return {
    ...base,
    dryRun:
      dry.kind === 'answered'
        ? { kind: 'passes', changes: step.action === 'run' || (step.action === 'agree' && dry.value === true) }
        : dry.kind === 'reverted'
          ? { kind: 'refused', refusal: refusalFromError(dry.error) }
          : { kind: 'unreadable', reason: dry.reason },
  };
}

async function readBand(own: OwnStateClient, diamond: Hex, asset: Hex, rateBps: bigint, days: bigint): Promise<PostRateBand> {
  try {
    const { value: v } = await own.read((c) => readBandVerdict(c, diamond, asset, days, rateBps));
    if (v.kind !== 'outside') return { ...v, rateBps };
    const windows = await own.read((c) => readWindowAverages(c, diamond, asset)).then(
      (x) => x.value,
      () => null,
    );
    return { ...v, rateBps, windows };
  } catch (e) {
    return { kind: 'unread', reason: refusalFromError(e).reason };
  }
}

/** Whether this step gives the loan its new terms at once; null when the
 *  protocol's own run did not answer. */
export const changesNow = (r: ChangeReview): boolean | null => (r.dryRun.kind === 'passes' ? r.dryRun.changes : null);

/** Agreeing to these terms would complete the change at once: the other
 *  side's agreement to them counts and this one need not wait. */
function meetsOther(r: ChangeReview): boolean {
  if (r.step.action !== 'agree' || r.terms === null || r.preview === null) return false;
  const other = r.agreements[otherSide(r.step.side)];
  return other !== null && other.standing === 'counts' && sameTerms(other, r.terms) && r.preview.wait[r.step.side] === 0n;
}

/** The most the borrower's side agreed may leave its vault. */
export function ceilingOf(r: ChangeReview): bigint | null {
  if (r.step.action === 'agree' && r.step.side === 'borrower') return r.step.maxPayment;
  return standsOpen(r.agreements.borrower) ? r.agreements.borrower.maxPayment : null;
}

export interface ChangeStop {
  code: string;
  reason: string;
}

/** A refusal in this step's own words where the shared text would speak of
 *  the wrong side, and as the protocol gave it otherwise. */
export function changeRefusalText(refusal: Refusal, side: ChangeSide, copy: Pick<CopyAccess, 'text'>): string {
  switch (refusal.code) {
    case SANCTIONED:
      return copy.text('changeTerms.refAccount');
    case RATE_FAR_ERROR:
      return copy.text('changeTerms.refRateFar');
    case 'LoanChangeAboveCeiling':
      return copy.text(side === 'borrower' ? 'changeTerms.refCeilingYou' : 'changeTerms.refCeilingOther');
    case 'LoanChangeLoanMoved':
      return copy.text('changeTerms.refMoved');
    case 'TermsLeaveLoanLate':
      return copy.text('changeTerms.refStillLate');
    default:
      return refusal.reason;
  }
}

/**
 * What stops the step now, in order; empty when nothing does. `amount` writes
 * a figure in the loan's asset.
 */
export function changeStops(r: ChangeReview, account: Hex, farConfirmed: boolean, amount: (v: bigint) => string, copy: Copy): ChangeStop[] {
  const { text, format } = copy;
  const s = r.step;
  const stop = (code: string, reason: string): ChangeStop[] => [{ code: `ChangeTerms:${code}`, reason }];
  if (r.holders[s.side]?.toLowerCase() !== account.toLowerCase()) return stop('notHolder', text('changeTerms.stopNotHolder'));
  if (s.action === 'withdraw') {
    if (r.agreements[s.side] === null) return stop('none', text('changeTerms.stopNothingToTakeBack'));
  } else {
    const p = r.preview;
    if (p === null) return stop('none', text('changeTerms.stopNothingAgreed'));
    if (p.refusal !== null) return [{ code: p.refusal.code, reason: changeRefusalText(p.refusal, s.side, copy) }];
    if (s.action === 'run' && !readyToRun(r.agreements)) return stop('notReady', text('changeTerms.stopNotReady'));
    if (s.action === 'agree') {
      const from = r.now + p.wait[s.side];
      const least = leastAddedDays(p.dueBefore, from);
      if (s.addedDays < least) return stop('late', format('changeTerms.errDaysLate', { days: least.toString() }));
      if (s.until < from) return stop('until', format('changeTerms.stopUntilEarly', { time: formatUtc(from) }));
      if (s.until > r.now + LOAN_CHANGE_MAX_STANDING_SECONDS) return stop('until', text('changeTerms.stopUntilLate'));
      if (s.side === 'borrower' && s.maxPayment < p.total) return stop('ceiling', format('changeTerms.stopCeiling', { total: amount(p.total), max: amount(s.maxPayment) }));
    }
    if (s.action === 'run' || meetsOther(r)) {
      const max = ceilingOf(r);
      if (max !== null && max < p.total) return stop('ceiling', text(s.side === 'borrower' ? 'changeTerms.refCeilingYou' : 'changeTerms.refCeilingOther'));
      const pays = payableNow(p, r.now);
      if (pays < p.total && p.freeOpens.kind === 'at' && p.reserve + p.free >= p.total) {
        return stop('fundsLater', format(s.side === 'borrower' ? 'changeTerms.stopFundsLaterYou' : 'changeTerms.stopFundsLaterOther', { total: amount(p.total), time: formatUtc(p.freeOpens.time) }));
      }
      if (pays < p.total) return stop('funds', format(s.side === 'borrower' ? 'changeTerms.stopFundsYou' : 'changeTerms.stopFundsOther', { total: amount(p.total), pays: amount(pays) }));
    }
  }
  if (r.dryRun.kind === 'refused') return [{ code: r.dryRun.refusal.code, reason: changeRefusalText(r.dryRun.refusal, s.side, copy) }];
  if (r.dryRun.kind === 'unreadable') return stop('unread', format('flow.unreadable', { reason: r.dryRun.reason }));
  if (s.action === 'agree' && isFar(r) && !farConfirmed) return stop('rateFar', text('changeTerms.stopRateFar'));
  return [];
}

const big = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);
const agreementKey = (a: SideAgreement | null) => (a === null ? null : [a.standing, a.rateBps, a.addedDays, a.until, a.countsFrom, a.maxPayment, a.farConfirmed]);

/**
 * What a re-read found changed, in words; null when nothing the review binds
 * moved. The interest grows with every second: its figures are restated, and
 * only a total that crosses the highest payment or what can pay it stops the
 * step.
 */
export function changeMoved(a: ChangeReview, b: ChangeReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (a.agreements.loanMark !== b.agreements.loanMark) return text('changeTerms.movedLoan');
  if (JSON.stringify([agreementKey(a.agreements.borrower), agreementKey(a.agreements.lender)], big) !== JSON.stringify([agreementKey(b.agreements.borrower), agreementKey(b.agreements.lender)], big))
    return text('changeTerms.movedAgreement');
  const dates = (r: ChangeReview) =>
    JSON.stringify([r.preview?.dueBefore, r.preview?.dueAfter, r.preview?.graceEndBefore, r.preview?.graceEndAfter, r.preview?.wait.borrower, r.preview?.wait.lender, r.preview?.openingFee], big);
  if (dates(a) !== dates(b)) return text('changeTerms.movedFigures');
  const late = (r: ChangeReview) => (r.preview?.lateFee ?? 0n) > 0n;
  if (late(a) !== late(b)) return text('changeTerms.movedFigures');
  if (isFar(a) !== isFar(b)) return text('changeTerms.movedBand');
  if (changesNow(a) !== changesNow(b) && changesNow(a) !== null && changesNow(b) !== null) return text('changeTerms.movedWhen');
  return null;
}
