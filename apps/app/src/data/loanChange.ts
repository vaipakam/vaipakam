/**
 * #4192 — a running loan's agreed change of terms: both sides' standing
 * agreements (`getLoanChange`), what a change to given terms would be now
 * (`previewLoanChange`), and the review of one step built from the two.
 *
 * Every date, amount and refusal is the contract's own answer; nothing here
 * works one out. The agreements are read from the chain each time: one that
 * ended because a position moved, a payment was made or an account was locked
 * leaves no event, so no recorded event says that an agreement still stands.
 *
 * Trust rules: a Diamond that does not route the reads is `unsupported`; any
 * other failed read is `unknown`, never "no agreement". Each read is made at
 * one block, and that block's time is the clock its dates are compared with.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { decodeErrorResult, type Address, type Hex, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { LOAN_CHANGE_MAX_STANDING_SECONDS, type LoanChangeAgreement } from '@vaipakam/lib/loanChangeCommitment';
import { useActiveChain } from '../chain/useActiveChain';
import { freshData } from '../lib/freshData';
import { isFunctionDoesNotExistRevert } from '../contracts/preflights';

const DAY = 86_400n;
const NEVER = 2n ** 256n - 1n;

type Ctx = { client: PublicClient; diamond: Address };

export type ChangeSide = 'borrower' | 'lender';
export const otherSide = (s: ChangeSide): ChangeSide => (s === 'lender' ? 'borrower' : 'lender');

/** The new terms: the rate from the change on, and the whole days the due
 *  date moves later (0 = it stays). */
export interface ChangeTerms {
  rateBps: bigint;
  addedDays: bigint;
}

export const sameTerms = (a: ChangeTerms, b: ChangeTerms): boolean =>
  a.rateBps === b.rateBps && a.addedDays === b.addedDays;

/** `LibLoanConsent.Standing`; `unknown` is a value this build has no name for. */
export type Standing = 'waiting' | 'counts' | 'ended' | 'unknown';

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

/** An agreement that counts now, or will once its wait is over. */
export const standsOpen = (a: SideAgreement | null): a is SideAgreement =>
  a !== null && (a.standing === 'counts' || a.standing === 'waiting');

/** Both sides agreed to the same terms and both agreements count. */
export const readyToRun = (a: Agreements): boolean =>
  a.borrower?.standing === 'counts' && a.lender?.standing === 'counts' && sameTerms(a.borrower, a.lender);

interface RawConsent {
  rateBps: number | bigint;
  addedDays: number | bigint;
  until: bigint;
  countsFrom: bigint;
  rateFarFromAverageAcknowledged: boolean;
  maxPayment: bigint;
}

function agreementFrom(c: RawConsent, standing: number | bigint): SideAgreement | null {
  const n = Number(standing);
  if (n === 0) return null;
  return {
    standing: (['', 'waiting', 'counts', 'ended'] as const)[n] || 'unknown',
    rateBps: BigInt(c.rateBps),
    addedDays: BigInt(c.addedDays),
    until: BigInt(c.until),
    countsFrom: BigInt(c.countsFrom),
    farConfirmed: c.rateFarFromAverageAcknowledged,
    maxPayment: c.maxPayment,
  };
}

export async function readAgreements({ client, diamond }: Ctx, loanId: number, blockNumber: bigint): Promise<Agreements> {
  const [b, bs, l, ls, loanMark] = (await client.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getLoanChange',
    args: [BigInt(loanId)],
    blockNumber,
  })) as readonly [RawConsent, number, RawConsent, number, Hex];
  return { borrower: agreementFrom(b, bs), lender: agreementFrom(l, ls), loanMark };
}

/** When the borrower's other free balance may be used for the change. */
export type FreeOpens = { kind: 'now' } | { kind: 'at'; time: bigint } | { kind: 'locked' };

/** What a change to given terms would be now, as the contract previews it. */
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
   *  balance of the asset once that opens. */
  reserve: bigint;
  free: bigint;
  freeOpens: FreeOpens;
  dueBefore: bigint;
  dueAfter: bigint;
  graceEndBefore: bigint;
  graceEndAfter: bigint;
  /** Non-zero when the rate is outside the average's warning band. */
  rateWarnings: number;
  /** How long each side's agreement waits before it counts, in seconds. */
  wait: Readonly<Record<ChangeSide, bigint>>;
  /** The refusal the change would meet, as revert bytes; null = none. */
  refusal: Hex | null;
}

interface RawPreview {
  interest: bigint;
  lateFee: bigint;
  extensionFee: bigint;
  lenderShare: bigint;
  earlierSellersShare: bigint;
  owedAtDueBefore: bigint;
  owedAtDueAfter: bigint;
  reserveForIt: bigint;
  freeForIt: bigint;
  freeOpensAt: bigint;
  maturityBefore: bigint;
  maturityAfter: bigint;
  graceEndBefore: bigint;
  graceEndAfter: bigint;
  rateWarnings: number | bigint;
  borrowerWait: bigint;
  lenderWait: bigint;
  refusal: Hex;
}

export async function readChangePreview(
  { client, diamond }: Ctx,
  loanId: number,
  terms: ChangeTerms,
  blockNumber: bigint,
): Promise<ChangePreview> {
  const p = (await client.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'previewLoanChange',
    args: [BigInt(loanId), terms.rateBps, terms.addedDays],
    blockNumber,
  })) as unknown as RawPreview;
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
    freeOpens:
      p.freeOpensAt === 0n ? { kind: 'now' } : p.freeOpensAt === NEVER ? { kind: 'locked' } : { kind: 'at', time: p.freeOpensAt },
    dueBefore: p.maturityBefore,
    dueAfter: p.maturityAfter,
    graceEndBefore: p.graceEndBefore,
    graceEndAfter: p.graceEndAfter,
    rateWarnings: Number(p.rateWarnings),
    wait: { borrower: BigInt(p.borrowerWait), lender: BigInt(p.lenderWait) },
    refusal: p.refusal === '0x' ? null : p.refusal,
  };
}

/** What the borrower's side can pay at `now`. */
export function payableNow(p: Pick<ChangePreview, 'reserve' | 'free' | 'freeOpens'>, now: bigint): bigint {
  const open = p.freeOpens.kind === 'now' || (p.freeOpens.kind === 'at' && p.freeOpens.time <= now);
  return p.reserve + (open ? p.free : 0n);
}

/** Whole days left to the new due date, a part day as a day: the term the
 *  contract compares the new rate for. */
export const daysLeft = (dueAfter: bigint, now: bigint): bigint =>
  dueAfter <= now ? 0n : (dueAfter - now + DAY - 1n) / DAY;

/** The refusal's error name, or null when it has none this build knows. */
export function refusalName(data: Hex): string | null {
  try {
    return decodeErrorResult({ abi: DIAMOND_ABI_VIEM, data }).errorName;
  } catch {
    return null;
  }
}

/** Refusals that speak of the terms asked for, not of the loan. */
const TERM_REFUSALS: ReadonlySet<string> = new Set([
  'LoanChangeNothing',
  'LoanChangeRateTooHigh',
  'LoanChangeTermTooLong',
  'LoanChangeShortensGrace',
  'TermsLeaveLoanLate',
]);

/**
 * The least whole days a change has to add so that the loan is on time once
 * both agreements count: past the due date now, or past it by the time a
 * waiting agreement starts to count. The change needs both sides' agreements,
 * so the longer wait decides. null = any change leaves the loan on time.
 */
export interface LeastDays {
  days: bigint;
  /** Past the due date already, not only by the end of the wait. */
  lateNow: boolean;
  /** The wait the days are counted from the end of, in seconds; 0 = none. */
  wait: bigint;
}

export function leastDays(p: Pick<ChangePreview, 'dueBefore' | 'wait'>, now: bigint): LeastDays | null {
  const wait = p.wait.borrower > p.wait.lender ? p.wait.borrower : p.wait.lender;
  const counts = now + wait;
  if (p.dueBefore > counts) return null;
  return { days: (counts - p.dueBefore) / DAY + 1n, lateNow: p.dueBefore <= now, wait };
}

export type LoanChangeState =
  | { kind: 'unsupported' }
  | { kind: 'unknown' }
  | {
      kind: 'ready';
      agreements: Agreements;
      rateBps: bigint;
      /** Why the loan takes no change at all now, as revert bytes. */
      closed: Hex | null;
      /** Set when a change has to move the due date to leave the loan on time. */
      leastDays: LeastDays | null;
    };

async function readLoanTerms({ client, diamond }: Ctx, loanId: number, blockNumber: bigint) {
  return (await client.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getLoanDetails',
    args: [BigInt(loanId)],
    blockNumber,
  })) as unknown as { interestRateBps: bigint; principalAsset: Address; borrowerTokenId: bigint; lenderTokenId: bigint };
}

/**
 * The card's read: both agreements, and whether the loan itself refuses a
 * change now. The contract answers that for any terms, so the smallest change
 * is asked (one day later at today's rate) and only an answer about the loan
 * or its two accounts is kept.
 */
export async function readLoanChange(ctx: Ctx, loanId: number): Promise<LoanChangeState> {
  try {
    const { number: blockNumber, timestamp } = await ctx.client.getBlock({ blockTag: 'latest' });
    const [agreements, loan] = await Promise.all([
      readAgreements(ctx, loanId, blockNumber),
      readLoanTerms(ctx, loanId, blockNumber),
    ]);
    const rateBps = BigInt(loan.interestRateBps);
    const probe = await readChangePreview(ctx, loanId, { rateBps, addedDays: 1n }, blockNumber);
    const aboutTerms = probe.refusal !== null && TERM_REFUSALS.has(refusalName(probe.refusal) ?? '');
    return {
      kind: 'ready',
      agreements,
      rateBps,
      closed: aboutTerms ? null : probe.refusal,
      leastDays: leastDays(probe, timestamp),
    };
  } catch (e) {
    return { kind: isFunctionDoesNotExistRevert(e) ? 'unsupported' : 'unknown' };
  }
}

export const loanChangeQueryKey = (chainId: number, loanId: number) => ['loanChange', chainId, loanId] as const;

export function useLoanChange(loanId: number, enabled: boolean) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: loanChangeQueryKey(readChain.chainId, loanId),
    enabled: enabled && Boolean(client),
    // A waiting agreement starts to count, and the other side may agree, with
    // no act on this page.
    refetchInterval: (query: { state: { data?: LoanChangeState } }) =>
      query.state.data?.kind === 'unsupported' ? false : 60_000,
    queryFn: () => readLoanChange({ client: client as PublicClient, diamond: readChain.diamondAddress as Address }, loanId),
  });
  return { ...q, data: freshData(q) };
}

// ─── The review of one step ──────────────────────────────────────────────

/** The step under review, with what the reader chose for it. */
export type ChangeStep =
  | ({ action: 'agree'; side: ChangeSide; maxPayment: bigint; until: bigint } & ChangeTerms)
  | { action: 'run'; side: ChangeSide };

/** Which side of the average the new rate is far on, with the average. */
export interface FarRate {
  above: boolean;
  averageBps: number;
}

export interface ChangeReview {
  loanId: number;
  step: ChangeStep;
  /** The terms the step is about. */
  terms: ChangeTerms;
  rateNowBps: bigint;
  positionTokens: Readonly<Record<ChangeSide, bigint>>;
  agreements: Agreements;
  preview: ChangePreview;
  /** Set when the rate changes and lands outside the warning band. */
  far: FarRate | null;
  /** The chain's time at the block read. */
  now: bigint;
}

/** The far-rate read, handed in so this module stays free of it in tests. */
export type FarRateRead = (asset: Address, termDays: bigint, rateBps: bigint) => Promise<FarRate | null>;

/** Reads the review; null when `run` finds no terms to complete. */
export async function readChangeReview(
  ctx: Ctx,
  loanId: number,
  step: ChangeStep,
  readFar: FarRateRead,
): Promise<ChangeReview | null> {
  const block = await ctx.client.getBlock({ blockTag: 'latest' });
  const [loan, agreements] = await Promise.all([
    readLoanTerms(ctx, loanId, block.number),
    readAgreements(ctx, loanId, block.number),
  ]);
  const from = step.action === 'agree' ? step : agreements.borrower;
  if (from === null) return null;
  const terms = { rateBps: from.rateBps, addedDays: from.addedDays };
  const preview = await readChangePreview(ctx, loanId, terms, block.number);
  const rateNowBps = BigInt(loan.interestRateBps);
  const far =
    terms.rateBps === rateNowBps || preview.rateWarnings === 0
      ? null
      : await readFar(loan.principalAsset, daysLeft(preview.dueAfter, block.timestamp), terms.rateBps);
  return {
    loanId,
    step,
    terms,
    rateNowBps,
    positionTokens: { borrower: BigInt(loan.borrowerTokenId), lender: BigInt(loan.lenderTokenId) },
    agreements,
    preview,
    far,
    now: block.timestamp,
  };
}

/**
 * Whether the step gives the loan its new terms at once. Completing always
 * does; agreeing does when the other side's agreement to the same terms counts
 * and this one need not wait: the contract's own rule, from its own reads. The
 * run of the signed call is compared with it before anything is sent.
 */
export function changesNow(r: ChangeReview): boolean {
  if (r.step.action === 'run') return true;
  const other = r.agreements[otherSide(r.step.side)];
  return other !== null && other.standing === 'counts' && sameTerms(other, r.terms) && r.preview.wait[r.step.side] === 0n;
}

/** The most the borrower's side agreed may leave its vault. */
export function ceilingOf(r: ChangeReview): bigint | null {
  if (r.step.action === 'agree' && r.step.side === 'borrower') return r.step.maxPayment;
  return standsOpen(r.agreements.borrower) ? r.agreements.borrower.maxPayment : null;
}

/** The agreement an `agree` step records, as it is signed and sent. */
export function agreementOf(r: ChangeReview, farConfirmed: boolean): LoanChangeAgreement {
  const s = r.step;
  if (s.action !== 'agree') throw new Error('this step records no agreement');
  return {
    loanId: BigInt(r.loanId),
    lenderSide: s.side === 'lender',
    rateBps: s.rateBps,
    addedDays: s.addedDays,
    loanMark: r.agreements.loanMark,
    until: s.until,
    // The lender's side pays nothing, and says so.
    maxPayment: s.side === 'lender' ? 0n : s.maxPayment,
    // Confirmed only where the contract asks for it and the reader said yes.
    rateFarFromAverageAcknowledged: r.far !== null && farConfirmed,
  };
}

/** What stops the step now; null when nothing the reads can say does. */
export type ChangeStop =
  | { kind: 'refused'; data: Hex }
  | { kind: 'notReady' }
  | { kind: 'untilEarly'; from: bigint }
  | { kind: 'untilLate' }
  | { kind: 'ceilingLow'; total: bigint; max: bigint }
  | { kind: 'ceilingAgreed' }
  | { kind: 'rateUnconfirmed' }
  | { kind: 'funds'; total: bigint; pays: bigint };

export function changeStop(r: ChangeReview): ChangeStop | null {
  const { step: s, preview: p } = r;
  if (p.refusal !== null) return { kind: 'refused', data: p.refusal };
  if (s.action === 'run' && !readyToRun(r.agreements)) return { kind: 'notReady' };
  if (s.action === 'agree') {
    const from = r.now + p.wait[s.side];
    if (s.until < from) return { kind: 'untilEarly', from };
    if (s.until > r.now + LOAN_CHANGE_MAX_STANDING_SECONDS) return { kind: 'untilLate' };
    if (s.side === 'borrower' && s.maxPayment < p.total) return { kind: 'ceilingLow', total: p.total, max: s.maxPayment };
  }
  if (changesNow(r)) {
    const max = ceilingOf(r);
    if (max !== null && max < p.total) return { kind: 'ceilingAgreed' };
    // A rate now outside the band needs both sides' confirmation. This side
    // gives its own in the review; the recorded ones cannot be given for it.
    const recorded = s.action === 'run' ? [r.agreements.borrower, r.agreements.lender] : [r.agreements[otherSide(s.side)]];
    if (r.far !== null && recorded.some((a) => a !== null && !a.farConfirmed)) return { kind: 'rateUnconfirmed' };
    const pays = payableNow(p, r.now);
    if (pays < p.total) return { kind: 'funds', total: p.total, pays };
  }
  return null;
}

/** What a re-read found changed since the review; null when nothing the
 *  review binds moved. The interest grows with every second: only a total that
 *  crosses a limit stops the step, and {@link changeStop} says so. */
export type ChangeMoved = 'loan' | 'agreement' | 'figures' | 'band' | 'when';

export function changeMoved(a: ChangeReview, b: ChangeReview): ChangeMoved | null {
  const key = (...v: unknown[]) => JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? x.toString() : x));
  if (key(a.agreements.loanMark, a.rateNowBps) !== key(b.agreements.loanMark, b.rateNowBps)) return 'loan';
  if (key(a.agreements.borrower, a.agreements.lender) !== key(b.agreements.borrower, b.agreements.lender)) return 'agreement';
  const dates = ({ preview: p }: ChangeReview) =>
    key(p.dueBefore, p.dueAfter, p.graceEndBefore, p.graceEndAfter, p.wait.borrower, p.wait.lender, p.lateFee > 0n);
  // The opening fee is a stated part of the total and does not grow by itself.
  if (dates(a) !== dates(b) || a.preview.openingFee !== b.preview.openingFee) return 'figures';
  if ((a.far?.above ?? null) !== (b.far?.above ?? null)) return 'band';
  return changesNow(a) !== changesNow(b) ? 'when' : null;
}
