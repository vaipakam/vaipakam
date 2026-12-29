/**
 * #4740 — Repay all parts: every running loan of one borrowing repaid in
 * full in ONE transaction, through the protocol's batch entry
 * (`MulticallFacet.multicall`, which keeps the signer as the caller of every
 * step). Each part is the ordinary `repayLoan`, sent with
 * `allowFailure: false`, so either every part is repaid or none is: a part
 * the protocol refuses stops the whole transaction and nothing moves.
 *
 * A borrowing is one owner's loans on one pair, so every part pays in the
 * same lending token and one approval covers them all. The review reads, per
 * part, the same facts the single repayment reads (`readLoanFacts`) and the
 * protocol's own payoff figure now and at ONE moment shared by every part,
 * a short while ahead and never past the earliest grace end among them. The
 * approval is set to exactly the sum of the parts' figures at that moment,
 * lowered as well as raised (`approvalCap`), and what the repayment does not
 * use of it is put back afterwards.
 *
 * Which part would stop the transaction is named before signing: the batch
 * is dry-run with every part allowed to fail on its own, under the reviewed
 * approval written in as a state override (`allowanceOverride`), so each
 * part answers for itself in the order the real transaction runs them. The
 * real transaction re-raises a failing part's revert with no index, so this
 * per-part answer is the only place the part is named. Where no override can
 * be confirmed for the token, the same dry run is asked after the approval,
 * before the repayment is sent.
 *
 * Only the borrowing's owner repays all parts here: a loan counts in a
 * borrowing only while its owner holds its borrower position, so each part's
 * collateral returns to the payer. Paying from the vault is not offered on
 * this screen; it pays from the wallet only.
 *
 * Everything below the reads is pure, so the rules are tested once.
 */
import { erc20Abi, type Abi, type PublicClient, type StateOverride } from 'viem';
import { BorrowingFacetABI, LoanFacetABI, RepayFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromRevertData } from '../claims/claimAll';
import { refusalFromError } from '../eligibility/refusal';
import { repayVerdict, STATUS_ACTIVE, STATUS_FALLBACK_PENDING, type RepayWindow } from '../eligibility/repay';
import { fullCap } from './window';
import type { Refusal, Verdict } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { answerOrNull } from '../reads/answer';
import { allowanceSteps } from '../tx/approval';
import { findAllowanceOverride } from '../tx/allowanceOverride';
import { batchCall } from '../tx/batch';
import { askThrough } from '../tx/simulate';
import { tokenAcceptsApproval } from '../offers/reads';
import { ORDER_STEP } from '../positions/positionNft';
import { putBackPrompts } from './approvalCap';
import { PAYOFF_WINDOW_SECONDS, readPayoffAt } from './payoff';
import { dateSooner, PAYOFF_MIN_LEAD_SECONDS, readLoanFacts, STATED_LOAN_FIELDS } from './repayReview';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const BORROWING = BorrowingFacetABI as Abi;
const REPAY = RepayFacetABI as Abi;
const LOAN = LoanFacetABI as Abi;

/** `MulticallFacet.MAX_MULTICALL_CALLS`. A borrowing holds at most 16 loans,
 *  so one batch always fits; the bound is checked, never assumed. */
export const REPAY_ALL_MAX_PARTS = 30;

type LoanFacts = Awaited<ReturnType<typeof readLoanFacts>>;

/** One part as the review states it. */
export interface RepayAllPart {
  loanId: bigint;
  loan: LoanDetails;
  lenderHolder: Hex | null;
  borrowerHolder: Hex | null;
  graceEnd: bigint | null;
  /** Whether the protocol takes a repayment now, by its own answer; null
   *  when unread. */
  repayWindow: RepayWindow | null;
  maturity: bigint | null;
  borrowerLock: number | null;
  swapOrderDead: boolean | null;
  /** Whether the pending order comes down for this step (true) or refuses it
   *  (false); null when none is pending or it was not read. */
  orderGivesWay: boolean | null;
  /** The loan's refinance request, as the single repayment reads it. */
  refinance: { offerId: bigint; live: boolean } | null;
  /** The protocol's payoff figure now, and at the review's shared moment. */
  now: bigint;
  atBy: bigint;
  verdict: Verdict;
}

/** The dry run's answer: per part in send order, null where the part passes
 *  and its refusal where the protocol refuses it; or why it was not asked. */
export type RepayAllDryRun =
  | { kind: 'asked'; results: { loanId: bigint; refusal: Refusal | null }[] }
  /** No override could be confirmed for the token: asked after the approval. */
  | { kind: 'after-approval' }
  | { kind: 'unreadable'; reason: string };

export interface RepayAllReview {
  identity: string;
  borrowingId: bigint;
  owner: Hex;
  asset: Hex;
  /** The running parts (active or in fallback), in the borrowing's order. */
  parts: RepayAllPart[];
  /** Loans the borrowing still counts that could not be read: the review
   *  cannot state them, so it does not offer the repayment. */
  unread: bigint[];
  chainNow: bigint;
  chainReadAt: number;
  /** The one moment every part's later figure is read at. */
  by: bigint;
  /** Whether `by` is the earliest grace end among the parts, rather than the
   *  usual window: a repayment after it is refused anyway. */
  capped: boolean;
  totalNow: bigint;
  totalBy: bigint;
  balance: bigint;
  allowance: bigint;
  approvalSteps: number;
  dryRun: RepayAllDryRun;
  readAt: number;
}

/** The parts a borrowing still counts, as read: null when the list or the
 *  owner could not be read. */
export async function readBorrowingParts(c: PublicClient, diamond: Hex, borrowingId: bigint, blockNumber?: bigint): Promise<{ owner: Hex; asset: Hex; loanIds: bigint[] } | null> {
  const read = <T>(functionName: string, args: readonly unknown[]) => answerOrNull(c.readContract({ address: diamond, abi: BORROWING, functionName, args, blockNumber }) as Promise<T>);
  const [b, ids] = await Promise.all([read<{ owner: Hex; lendingAsset: Hex }>('getBorrowing', [borrowingId]), read<readonly bigint[]>('getBorrowingLoans', [borrowingId])]);
  if (b === null || ids === null) return null;
  const counts = await Promise.all(ids.map((id) => read<number>('borrowingDropReason', [borrowingId, id])));
  if (counts.some((x) => x === null)) return null;
  return { owner: b.owner, asset: b.lendingAsset, loanIds: ids.filter((_, i) => Number(counts[i]) === 0) };
}

/** Whether a loan's status is one a full repayment is asked for. */
export function isRunningPart(status: number): boolean {
  return status === STATUS_ACTIVE || status === STATUS_FALLBACK_PENDING;
}

/**
 * The one moment every part's later figure is read at: the usual window
 * ahead, cut to the earliest grace end among the parts (a part in fallback
 * has none). A kept moment from an earlier read stays while it is still far
 * enough ahead and no part's grace ends before it, so a re-read compares
 * like with like.
 */
export function sharedMoment(
  chainNow: bigint,
  graceEnds: readonly (bigint | null)[],
  keep: { by: bigint; capped: boolean } | null,
): { by: bigint; capped: boolean } {
  const ends = graceEnds.filter((g): g is bigint => g !== null);
  const cap = ends.length === 0 ? null : ends.reduce((a, b) => (b < a ? b : a));
  // An uncapped kept moment stays only while no part's grace ends before it:
  // a part added since (or a moved grace end) must cut it, or the review
  // would quote that part past its own grace end.
  const keepFits =
    keep !== null &&
    (keep.capped
      ? cap === keep.by
      : keep.by >= chainNow + BigInt(PAYOFF_MIN_LEAD_SECONDS) && (cap === null || keep.by <= cap));
  if (keepFits) return keep!;
  const ahead = chainNow + BigInt(PAYOFF_WINDOW_SECONDS);
  if (cap !== null && cap < ahead) return { by: cap > chainNow ? cap : chainNow, capped: true };
  return { by: ahead, capped: false };
}

/** The batch every part is sent in, in the borrowing's order. */
export function repayAllCall(loanIds: readonly bigint[]) {
  return batchCall(loanIds.map((loanId) => ({ abi: REPAY, functionName: 'repayLoan', args: [loanId] })));
}

/** The same calls, each allowed to fail on its own: the dry run that names
 *  each part's answer. Same order, so a part that fails here is the one that
 *  stops the real transaction, given every part before it passed. */
export function repayAllProbeCall(loanIds: readonly bigint[]) {
  const c = repayAllCall(loanIds);
  return { ...c, args: [c.args[0].map((x) => ({ ...x, allowFailure: true }))] as const };
}

/** Each part's answer from the probe's results. */
export function partResults(loanIds: readonly bigint[], results: readonly { success: boolean; returnData: Hex }[]): { loanId: bigint; refusal: Refusal | null }[] {
  return loanIds.map((loanId, i) => {
    const r = results[i];
    return { loanId, refusal: r === undefined ? refusalFromRevertData('0x') : r.success ? null : refusalFromRevertData(r.returnData) };
  });
}

/** The parts the dry run refused, in send order: the first one is the part
 *  that stops the transaction. */
export function refusedParts(d: RepayAllDryRun): { loanId: bigint; refusal: Refusal }[] {
  if (d.kind !== 'asked') return [];
  return d.results.filter((r): r is { loanId: bigint; refusal: Refusal } => r.refusal !== null);
}

/** The probe on one connection, at `blockNumber` when given, under
 *  `override` when given (the reviewed approval written in). */
export async function probeRepayAll(
  c: PublicClient,
  diamond: Hex,
  account: Hex,
  loanIds: readonly bigint[],
  override: StateOverride | undefined,
  blockNumber?: bigint,
): Promise<{ loanId: bigint; refusal: Refusal | null }[]> {
  const { result } = await c.simulateContract({ address: diamond, ...repayAllProbeCall(loanIds), account, stateOverride: override, blockNumber });
  return partResults(loanIds, result as readonly { success: boolean; returnData: Hex }[]);
}

/** The probe through the own rail. A probe whose parts may each fail does
 *  not revert as a whole, so a revert here is stated as unreadable. */
export async function askRepayAll(own: OwnStateClient, diamond: Hex, loanIds: readonly bigint[], override: StateOverride | undefined): Promise<RepayAllDryRun> {
  const asked = await askThrough(own, (c) => probeRepayAll(c, diamond, own.account, loanIds, override));
  if (asked.kind === 'unreadable') return { kind: 'unreadable', reason: asked.reason };
  if (asked.kind === 'reverted') return { kind: 'unreadable', reason: refusalFromError(asked.error).reason };
  return { kind: 'asked', results: asked.value };
}

function partOf(loanId: bigint, f: LoanFacts, now: bigint, atBy: bigint, chainNow: bigint, account: Hex, copy: Copy, readAt: number): RepayAllPart {
  const verdict = repayVerdict(
    {
      status: f.loan.status,
      assetType: f.loan.assetType,
      recordedLender: f.loan.lender,
      lenderHolder: f.lenderHolder,
      graceEnd: f.graceEnd,
      repayWindow: f.repayWindow,
      chainNow,
      borrowerLock: f.borrowerLock,
      swapOrderDead: f.swapOrderDead,
      orderGivesWay: f.orderGivesWay,
    },
    account,
    copy,
    readAt,
  );
  return {
    loanId,
    loan: f.loan,
    lenderHolder: f.lenderHolder,
    borrowerHolder: f.borrowerHolder,
    graceEnd: f.graceEnd,
    repayWindow: f.repayWindow,
    maturity: f.maturity,
    borrowerLock: f.borrowerLock,
    swapOrderDead: f.swapOrderDead,
    orderGivesWay: f.orderGivesWay,
    refinance: f.refinance,
    now,
    atBy,
    verdict,
  };
}

/** Reads the review. `keep` is the moment an earlier read reached. */
export async function readRepayAllReview(
  own: OwnStateClient,
  diamond: Hex,
  borrowingId: bigint,
  identity: string,
  copy: Copy,
  keep: { by: bigint; capped: boolean } | null = null,
): Promise<RepayAllReview> {
  const account = own.account;
  const r = <T>(fn: (c: PublicClient) => Promise<T>) => own.read(fn).then((x) => x.value);
  // One connection and one block for the parts list, the facts and both
  // figures, so the review is one snapshot and the shared moment is read
  // under one clock.
  const read = await r(async (c) => {
    const block = await c.getBlock({ blockTag: 'latest' });
    const chainReadAt = Date.now();
    const list = await readBorrowingParts(c, diamond, borrowingId, block.number);
    if (list === null) throw new Error('the borrowing could not be read');
    if (list.loanIds.length > REPAY_ALL_MAX_PARTS) throw new Error('the borrowing has more parts than one transaction takes');
    const facts = await Promise.all(list.loanIds.map((id) => readLoanFacts(c, diamond, id, { step: ORDER_STEP.RepaidInFull, by: account }, block.number).catch(() => null)));
    const running = list.loanIds.map((loanId, i) => ({ loanId, f: facts[i] ?? null })).filter((x) => x.f === null || isRunningPart(x.f.loan.status));
    const known = running.filter((x): x is { loanId: bigint; f: LoanFacts } => x.f !== null);
    const moment = sharedMoment(
      block.timestamp,
      known.map((x) => (x.f.loan.status === STATUS_FALLBACK_PENDING ? null : fullCap(x.f))),
      keep,
    );
    const figures = await Promise.all(
      known.map(async (x) => {
        const now = (await c.readContract({ address: diamond, abi: REPAY, functionName: 'calculateRepaymentAmount', args: [x.loanId], blockNumber: block.number })) as bigint;
        // Same block's state for both figures; only the later one's time moves.
        const atBy = moment.by === block.timestamp ? now : await readPayoffAt(c, diamond, x.loanId, moment.by, block.number);
        return { now, atBy };
      }),
    );
    return { list, block, chainReadAt, known, unread: running.filter((x) => x.f === null).map((x) => x.loanId), moment, figures };
  });
  const list = read.list;
  const readAt = Date.now();
  const parts = read.known.map((x, i) => partOf(x.loanId, x.f, read.figures[i]!.now, read.figures[i]!.atBy, read.block.timestamp, account, copy, readAt));
  const totalNow = parts.reduce((s, p) => s + p.now, 0n);
  const totalBy = parts.reduce((s, p) => s + p.atBy, 0n);
  const asset = list.asset;
  const [balance, allowance] = await r((c) =>
    Promise.all([
      c.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
      c.readContract({ address: asset, abi: erc20Abi, functionName: 'allowance', args: [account, diamond] }),
    ]),
  );
  const approvalSteps = (await allowanceSteps({ accepts: (amount) => r((c) => tokenAcceptsApproval(c, asset, account, diamond, amount)) }, allowance, totalBy)).length;
  const base = {
    identity,
    borrowingId,
    owner: list.owner,
    asset,
    parts,
    unread: read.unread,
    chainNow: read.block.timestamp,
    chainReadAt: read.chainReadAt,
    by: read.moment.by,
    capped: read.moment.capped,
    totalNow,
    totalBy,
    balance,
    allowance,
    approvalSteps,
    readAt,
  };
  // The dry run is asked only for a review that could be sent: every part
  // the app's own rule refuses is already named, and a wallet short of the
  // total fails every part for the same reason.
  const sendable = parts.length > 1 && read.unread.length === 0 && parts.every((p) => p.verdict.state === 'open') && balance >= totalNow;
  if (!sendable) return { ...base, dryRun: { kind: 'unreadable', reason: '' } };
  const ids = parts.map((p) => p.loanId);
  let override: StateOverride | undefined;
  if (allowance < totalBy || approvalSteps > 0) {
    const found = await r((c) => findAllowanceOverride(c, asset, account, diamond, totalBy)).catch(() => null);
    if (found === null) return { ...base, dryRun: { kind: 'after-approval' } };
    override = found;
  }
  return { ...base, dryRun: await askRepayAll(own, diamond, ids, override) };
}

/**
 * Whether every reviewed part still counts in the borrowing for `account`,
 * read at `blockNumber`: the borrowing's owner is still the payer and each
 * part is still counted (a part counts only while its owner holds the
 * borrower position). `repayLoan` itself lets anyone repay, so this is the
 * check that keeps the flow owner-only after the approval.
 */
export async function partsStillHeld(c: PublicClient, diamond: Hex, borrowingId: bigint, account: Hex, loanIds: readonly bigint[], blockNumber?: bigint): Promise<boolean> {
  const list = await readBorrowingParts(c, diamond, borrowingId, blockNumber);
  if (list === null) throw new Error('the borrowing could not be read');
  if (list.owner.toLowerCase() !== account.toLowerCase()) return false;
  const counted = new Set(list.loanIds.map((x) => x.toString()));
  return loanIds.every((id) => counted.has(id.toString()));
}

/** The part whose grace ends first among the parts already past maturity:
 *  its end is the last moment the whole batch can be sent. Null when no part
 *  is in grace. */
export function earliestGracePart(r: Pick<RepayAllReview, 'parts' | 'chainNow'>): RepayAllPart | null {
  let best: RepayAllPart | null = null;
  for (const p of r.parts) {
    if (p.graceEnd === null || p.maturity === null || r.chainNow < p.maturity) continue;
    if (best === null || p.graceEnd < best.graceEnd!) best = p;
  }
  return best;
}

/** Whether the connected wallet is the borrowing's owner: the only payer
 *  this screen serves. */
export function ownsBorrowing(r: Pick<RepayAllReview, 'owner'>, account: Hex): boolean {
  return r.owner.toLowerCase() === account.toLowerCase();
}

/** What stops the review here, in words, first to last (empty when nothing
 *  does): unread parts, the app's own rule per part, a wallet short of the
 *  total now, then the dry run's per-part refusals. */
export function repayAllBlockers(r: RepayAllReview, account: Hex, copy: Copy, shortText: (short: bigint) => string): string[] {
  const { text, format } = copy;
  if (!ownsBorrowing(r, account)) return [text('repayAll.notOwner')];
  if (r.parts.length < 2) return [text('repayAll.onePart')];
  const out: string[] = [];
  for (const id of r.unread) out.push(format('repayAll.partUnread', { id: id.toString() }));
  for (const p of r.parts)
    if (p.verdict.state !== 'open') out.push(format('repayAll.partStops', { id: p.loanId.toString(), reason: p.verdict.refusals[0]?.reason ?? text('repay.unread') }));
  if (out.length > 0) return out;
  if (r.balance < r.totalNow) return [shortText(r.totalNow - r.balance)];
  if (r.dryRun.kind === 'unreadable') return [format('flow.unreadable', { reason: r.dryRun.reason })];
  return refusedParts(r.dryRun).map((x) => format('repayAll.partStops', { id: x.loanId.toString(), reason: x.refusal.reason }));
}

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. The rules are the one repayment's (`changedBetween`). */
export function repayAllChanged(a: RepayAllReview, b: RepayAllReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  const ids = (r: RepayAllReview) => [...r.parts.map((p) => p.loanId.toString()), '|', ...r.unread.map((x) => x.toString())].join(',');
  if (a.owner.toLowerCase() !== b.owner.toLowerCase() || a.asset.toLowerCase() !== b.asset.toLowerCase() || ids(a) !== ids(b)) return text('repayAll.changedParts');
  for (let i = 0; i < a.parts.length; i++) {
    const x = a.parts[i]!;
    const y = b.parts[i]!;
    if (STATED_LOAN_FIELDS.some((k) => x.loan[k] !== y.loan[k])) return text('repay.changedLoan');
    if (
      x.borrowerHolder !== y.borrowerHolder ||
      x.borrowerLock !== y.borrowerLock ||
      x.swapOrderDead !== y.swapOrderDead ||
      x.orderGivesWay !== y.orderGivesWay ||
      dateSooner(x.graceEnd, y.graceEnd) ||
      dateSooner(x.maturity, y.maturity) ||
      x.repayWindow !== y.repayWindow ||
      x.refinance?.offerId !== y.refinance?.offerId ||
      x.refinance?.live !== y.refinance?.live
    )
      return text('repay.changedHolders');
    if (y.atBy > x.atBy) return text('repay.changedPayoff');
    if (x.verdict.state !== y.verdict.state || x.verdict.refusals[0]?.code !== y.verdict.refusals[0]?.code) return text('repay.changedVerdict');
  }
  if (b.by < a.by || b.totalBy > a.totalBy) return text('repay.changedPayoff');
  if (a.allowance !== b.allowance || a.approvalSteps !== b.approvalSteps || a.balance < a.totalNow !== b.balance < b.totalNow) return text('repay.changedFunds');
  const stop = (r: RepayAllReview) => (r.dryRun.kind === 'asked' ? refusedParts(r.dryRun).map((x) => `${x.loanId}:${x.refusal.code}`).join(',') : r.dryRun.kind);
  if (stop(a) !== stop(b)) return text('repay.changedVerdict');
  return null;
}

/** The wallet prompts: the approval's steps, then the one transaction. */
export function repayAllPrompts(r: Pick<RepayAllReview, 'approvalSteps'>): number {
  return r.approvalSteps + 1;
}

/** The prompts that may follow, to put back what the approval was not used for. */
export function repayAllPutBackPrompts(r: Pick<RepayAllReview, 'approvalSteps'>): number {
  return putBackPrompts(r.approvalSteps);
}

/** What the loan page offers: the loan's borrowing, its owner and how many
 *  of its parts are running; `none` when the loan counts in no borrowing;
 *  null when unread. */
export type RepayAllOffer = { kind: 'none' } | { kind: 'borrowing'; borrowingId: bigint; owner: Hex; running: number };

export async function readRepayAllOffer(c: PublicClient, diamond: Hex, loanId: bigint): Promise<RepayAllOffer | null> {
  const borrowingId = await answerOrNull(c.readContract({ address: diamond, abi: BORROWING, functionName: 'borrowingOf', args: [loanId] }) as Promise<bigint>);
  if (borrowingId === null) return null;
  if (borrowingId === 0n) return { kind: 'none' };
  const list = await readBorrowingParts(c, diamond, borrowingId);
  if (list === null) return null;
  const statuses = await Promise.all(
    list.loanIds.map((id) => answerOrNull((c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [id] }) as Promise<LoanDetails>).then((l) => Number(l.status)))),
  );
  if (statuses.some((s) => s === null)) return null;
  return { kind: 'borrowing', borrowingId, owner: list.owner, running: statuses.filter((s) => isRunningPart(s!)).length };
}

/** Whether the page offers Repay all parts to `account`: the owner of a
 *  borrowing with at least two running parts. */
export function offersRepayAll(o: RepayAllOffer | null, account: Hex): o is Extract<RepayAllOffer, { kind: 'borrowing' }> {
  return o !== null && o.kind === 'borrowing' && o.running >= 2 && o.owner.toLowerCase() === account.toLowerCase();
}
