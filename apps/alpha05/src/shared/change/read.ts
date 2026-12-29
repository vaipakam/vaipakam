/**
 * #4192 — what a running loan's agreed change of terms is read from: both
 * sides' standing agreements (`getLoanChange`) and what a change to given
 * terms would be now (`previewLoanChange`). Every date, amount and refusal is
 * the protocol's own answer; nothing here works one out.
 *
 * The agreements are read from the chain each time. One that ended because a
 * position moved, value left the loan or an account was locked leaves no
 * event, so no recorded event says that an agreement still stands.
 */
import type { PublicClient } from 'viem';
import { refusalFromData } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import CHANGE from '../abi/typed/LoanChangeFacet';

type Hex = `0x${string}`;

export { CHANGE as CHANGE_ABI };

export type ChangeSide = 'borrower' | 'lender';

export const otherSide = (s: ChangeSide): ChangeSide => (s === 'lender' ? 'borrower' : 'lender');

/** `LibLoanConsent.Standing`. */
export type Standing = 'none' | 'waiting' | 'counts' | 'ended' | 'unknown';
const STANDINGS: readonly Standing[] = ['none', 'waiting', 'counts', 'ended'];

/** The new terms: the rate from the change on, and the days the due date
 *  moves later (0 = it stays). */
export interface ChangeTerms {
  rateBps: bigint;
  addedDays: bigint;
}

export const sameTerms = (a: ChangeTerms, b: ChangeTerms): boolean => a.rateBps === b.rateBps && a.addedDays === b.addedDays;

/** One side's agreement as recorded, with where it stands now. */
export interface SideAgreement extends ChangeTerms {
  standing: Standing;
  until: bigint;
  countsFrom: bigint;
  farConfirmed: boolean;
  /** The most that may leave the borrower side's vault; 0 on the lender's. */
  maxPayment: bigint;
}

export interface Agreements {
  /** null when that side recorded none. */
  borrower: SideAgreement | null;
  lender: SideAgreement | null;
  /** The loan as it stands: an agreement names it. */
  loanMark: Hex;
}

/** An agreement that counts now or will once its wait is over. */
export const standsOpen = (a: SideAgreement | null): a is SideAgreement & { standing: 'counts' | 'waiting' } => a !== null && (a.standing === 'counts' || a.standing === 'waiting');

/** Both sides agreed to the same terms and both agreements count, so either
 *  side may complete the change. */
export const readyToRun = (a: Agreements): boolean => a.borrower?.standing === 'counts' && a.lender?.standing === 'counts' && sameTerms(a.borrower, a.lender);

interface RawConsent {
  rateBps: number;
  addedDays: number;
  until: bigint;
  countsFrom: bigint;
  rateFarFromAverageAcknowledged: boolean;
  maxPayment: bigint;
}

function agreementOf(c: RawConsent, standing: number): SideAgreement | null {
  const s = STANDINGS[standing] ?? 'unknown';
  if (s === 'none') return null;
  return {
    standing: s,
    rateBps: BigInt(c.rateBps),
    addedDays: BigInt(c.addedDays),
    until: c.until,
    countsFrom: c.countsFrom,
    farConfirmed: c.rateFarFromAverageAcknowledged,
    maxPayment: c.maxPayment,
  };
}

export async function readAgreements(c: PublicClient, diamond: Hex, loanId: bigint, blockNumber?: bigint): Promise<Agreements> {
  const [borrower, borrowerStanding, lender, lenderStanding, loanMark] = await c.readContract({ address: diamond, abi: CHANGE, functionName: 'getLoanChange', args: [loanId], blockNumber });
  return { borrower: agreementOf(borrower, borrowerStanding), lender: agreementOf(lender, lenderStanding), loanMark };
}

/** When the borrower's other free balance may be used for the change. */
export type FreeOpens = { kind: 'now' } | { kind: 'at'; time: bigint } | { kind: 'locked' };

/** What a change to `terms` would be now, as the protocol previews it. */
export interface ChangePreview {
  interest: bigint;
  lateFee: bigint;
  openingFee: bigint;
  /** Everything the borrower's side would pay now. */
  total: bigint;
  /** What of the interest and late fee the lender's side receives, and the
   *  part of that which goes to earlier sellers of the position. */
  lenderShare: bigint;
  earlierSellersShare: bigint;
  owedAtDueBefore: bigint;
  owedAtDueAfter: bigint;
  /** What can pay it: the loan's payment reserve first, then the other free
   *  balance of the asset, once that opens. */
  reserve: bigint;
  free: bigint;
  freeOpens: FreeOpens;
  dueBefore: bigint;
  dueAfter: bigint;
  graceEndBefore: bigint;
  graceEndAfter: bigint;
  rateWarnings: number;
  /** How long each side's agreement waits before it counts, in seconds. */
  wait: Readonly<Record<ChangeSide, bigint>>;
  /** Why the change is refused now; null when nothing refuses it. */
  refusal: Refusal | null;
}

const NEVER = 2n ** 256n - 1n;

export async function readChangePreview(c: PublicClient, diamond: Hex, loanId: bigint, terms: ChangeTerms, blockNumber?: bigint): Promise<ChangePreview> {
  const p = await c.readContract({ address: diamond, abi: CHANGE, functionName: 'previewLoanChange', args: [loanId, terms.rateBps, terms.addedDays], blockNumber });
  return {
    interest: p.interest,
    lateFee: p.lateFee,
    openingFee: p.extensionFee,
    total: p.interest + p.lateFee + p.extensionFee,
    lenderShare: p.lenderShare,
    earlierSellersShare: p.earlierSellersShare,
    owedAtDueBefore: p.owedAtDueBefore,
    owedAtDueAfter: p.owedAtDueAfter,
    reserve: p.reserveForIt,
    free: p.freeForIt,
    freeOpens: p.freeOpensAt === 0n ? { kind: 'now' } : p.freeOpensAt === NEVER ? { kind: 'locked' } : { kind: 'at', time: p.freeOpensAt },
    dueBefore: p.maturityBefore,
    dueAfter: p.maturityAfter,
    graceEndBefore: p.graceEndBefore,
    graceEndAfter: p.graceEndAfter,
    rateWarnings: Number(p.rateWarnings),
    wait: { borrower: p.borrowerWait, lender: p.lenderWait },
    refusal: p.refusal === '0x' ? null : refusalFromData(p.refusal, 0n),
  };
}

/** What the borrower's side can pay at `now`: the reserve, and the other free
 *  balance once it is open. */
export function payableNow(p: Pick<ChangePreview, 'reserve' | 'free' | 'freeOpens'>, now: bigint): bigint {
  const open = p.freeOpens.kind === 'now' || (p.freeOpens.kind === 'at' && p.freeOpens.time <= now);
  return p.reserve + (open ? p.free : 0n);
}

/** The fewest days a change made at `at` must add: its new due date has to lie
 *  ahead (`LibLoanTerms.requireOnTimeAt`). 0 when the due date it has does. */
export const leastAddedDays = (dueNow: bigint, at: bigint): bigint => (dueNow > at ? 0n : (at - dueNow) / 86_400n + 1n);

/** The loan's due date, the chain's time and each side's wait, read before any
 *  terms are chosen. The protocol answers these for any terms, so the smallest
 *  change is asked. */
export async function readChangeDue(c: PublicClient, diamond: Hex, loanId: bigint, rateBps: bigint): Promise<Pick<ChangePreview, 'dueBefore' | 'wait'> & { now: bigint }> {
  const block = await c.getBlock({ blockTag: 'latest' });
  const { dueBefore, wait } = await readChangePreview(c, diamond, loanId, { rateBps, addedDays: 1n }, block.number);
  return { dueBefore, wait, now: block.timestamp };
}

/** Refusals that speak of the terms asked for, not of the loan. */
const TERM_REFUSALS: ReadonlySet<string> = new Set(['LoanChangeNothing', 'LoanChangeRateTooHigh', 'LoanChangeTermTooLong', 'LoanChangeShortensGrace', 'TermsLeaveLoanLate']);

export interface ChangeCardRead {
  agreements: Agreements;
  /** Why the loan takes no change at all now; null when it may take one. */
  closed: Refusal | null;
}

/**
 * The card's read: both agreements, and whether the loan itself refuses a
 * change now. The protocol answers that for any terms, so the smallest change
 * is asked (one day later at today's rate) and only an answer about the loan
 * or its two accounts is kept.
 */
export async function readChangeCard(c: PublicClient, diamond: Hex, loanId: bigint, rateBps: bigint): Promise<ChangeCardRead> {
  const blockNumber = await c.getBlockNumber({ cacheTime: 0 });
  const [agreements, probe] = await Promise.all([readAgreements(c, diamond, loanId, blockNumber), readChangePreview(c, diamond, loanId, { rateBps, addedDays: 1n }, blockNumber)]);
  return { agreements, closed: probe.refusal !== null && !TERM_REFUSALS.has(probe.refusal.code) ? probe.refusal : null };
}
