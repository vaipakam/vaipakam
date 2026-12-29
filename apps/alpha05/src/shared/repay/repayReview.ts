/**
 * LN-21 / LN-16 — what a full-repayment review stands on, read in one go
 * through the wallet's connection: the loan as stored, who holds each
 * position now, the end of its grace period from the loan clock, the
 * borrower position's lock, the protocol's payoff now and a short while
 * ahead (payoff.ts), and the wallet's balance and allowance of what it
 * pays. The eligibility rule (eligibility/repay) turns these into the
 * verdict; the receipt (repayReceipt) states them.
 *
 * The payoff grows by the second, so a re-read does not count that growth
 * as a change: the moment the approval reaches is kept from the review it
 * was first read for, and only the figure AT that moment, or anything else
 * the review states, reopens the review. Once that moment is close, it is
 * moved forward and the review reopens with the new figure.
 */
import { sameVaultPay, vaultPayAvailability, type PaySource, type VaultPayAvailability, type VaultPayFacts } from '@vaipakam/lib/vaultPay';
import { erc20Abi, type Abi, type PublicClient } from 'viem';
import { LoanClockFacetABI, LoanFacetABI, RefinanceFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { repayVerdict, STATUS_FALLBACK_PENDING, type RepayWindow } from '../eligibility/repay';
import type { Verdict } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { allowanceSteps } from '../tx/approval';
import { putBackPrompts } from './approvalCap';
import { tokenAcceptsApproval } from '../offers/reads';
import { readPayoff, readPayoffAt, type Payoff } from './payoff';
import { ORDER_STEP, readBorrowerRoute, readLiveHolderOrNull, type OrderAsk } from '../positions/positionNft';
import { answerOrNull } from '../reads/answer';
import { readVaultPayFacts, vaultPayNote } from '../vault/vaultPay';
import { readRepayWindow, fullCap } from './window';

type Hex = `0x${string}`;

const LOAN = LoanFacetABI as Abi;
const LOAN_CLOCK = LoanClockFacetABI as Abi;
const REFINANCE = RefinanceFacetABI as Abi;

/** A kept moment closer than this to the chain's time is moved forward. */
export const PAYOFF_MIN_LEAD_SECONDS = 10 * 60;

export interface RepayReview {
  /** The wallet and network the review was read under (RB-REVIEW). */
  identity: string;
  loanId: bigint;
  loan: LoanDetails;
  lenderHolder: Hex | null;
  borrowerHolder: Hex | null;
  /** Effective end of the grace period (the loan clock); null when unread
   *  or when the loan is in fallback (a repayment then cures it). */
  graceEnd: bigint | null;
  /** Whether the protocol takes a repayment now, by its own answer; null
   *  when unread. */
  repayWindow: RepayWindow | null;
  /** The effective due date (the loan clock); null when unread or in
   *  fallback. Grace runs from here to `graceEnd`. */
  maturity: bigint | null;
  borrowerLock: number | null;
  /** #4245 — whether the pending swap-to-repay order can no longer fill;
   *  null when none is pending or unread. */
  swapOrderDead: boolean | null;
  /** Whether the pending order comes down for this step (true) or refuses it
   *  (false); null when none is pending or it was not read. */
  orderGivesWay: boolean | null;
  /** The refinance request recorded for this loan: its offer id (0n when
   *  none was ever recorded) and whether it still stands by the protocol's
   *  own rule (`getRefinanceRequest`'s `live`: not cancelled, taken,
   *  retargeted or expired, and its creator holds the borrower position);
   *  null when unread. It never holds a full repayment; the repayment ends
   *  a standing one, but its offer stays posted until its creator cancels
   *  it. The record keeps the last id after a cancel, so only a standing
   *  request is stated as posted. */
  refinance: { offerId: bigint; live: boolean } | null;
  payoff: Payoff;
  /** Whether `payoff.by` is the end of the grace period rather than the
   *  usual window: a repayment after it is refused anyway. */
  capped: boolean;
  balance: bigint;
  allowance: bigint;
  /** Wallet prompts the approval takes (0, 1, or 2 when the token must be
   *  set to zero first). A vault payment takes no approval: see
   *  `promptCount`. */
  approvalSteps: number;
  /** #4211 — where the payment comes from, as the payer chose. */
  source: PaySource;
  /** #4211 — the vault's side: read only for an ERC-20 loan whose borrower
   *  side the payer holds (no one else may pay from a vault); null
   *  otherwise. */
  vault: VaultPayFacts | null;
  verdict: Verdict;
  readAt: number;
}

/** The loan's own facts: one connection, read together. Shared with the
 *  partial repayment's review, which reads the same loan. */
export async function readLoanFacts(c: PublicClient, diamond: Hex, loanId: bigint, ask: Omit<OrderAsk, 'loanId'>, blockNumber?: bigint) {
  const loan = (await c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [loanId], blockNumber })) as LoanDetails;
  const [lenderHolder, borrowerHolder, dates, borrowerRoute, refinance, repayWindow] = await Promise.all([
    readLiveHolderOrNull(c, diamond, loan.lenderTokenId, blockNumber),
    readLiveHolderOrNull(c, diamond, loan.borrowerTokenId, blockNumber),
    loan.status === STATUS_FALLBACK_PENDING
      ? null
      : answerOrNull(c.readContract({ address: diamond, abi: LOAN_CLOCK, functionName: 'getLoanDeadlines', args: [loanId], blockNumber }) as Promise<readonly [bigint, bigint, bigint, bigint]>),
    readBorrowerRoute(c, diamond, loan.borrowerTokenId, { loanId, ...ask }, blockNumber),
    answerOrNull(c.readContract({ address: diamond, abi: REFINANCE, functionName: 'getRefinanceRequest', args: [loanId], blockNumber }) as Promise<readonly [bigint, boolean]>),
    readRepayWindow(c, diamond, loanId, blockNumber),
  ]);
  return {
    loan,
    lenderHolder,
    borrowerHolder,
    graceEnd: dates ? dates[3] : null,
    repayWindow,
    maturity: dates ? dates[2] : null,
    borrowerLock: borrowerRoute.lock,
    swapOrderDead: borrowerRoute.swapOrderDead,
    orderGivesWay: borrowerRoute.orderGivesWay,
    refinance: refinance ? { offerId: refinance[0], live: refinance[1] } : null,
  };
}

/**
 * Reads the review. `keepBy` is the moment an earlier read of this review
 * reached: it is kept while it is still at least PAYOFF_MIN_LEAD_SECONDS
 * ahead (or it is the end of the grace period), so a re-read compares like
 * with like.
 */
export async function readRepayReview(
  own: OwnStateClient,
  diamond: Hex,
  loanId: bigint,
  identity: string,
  copy: Pick<CopyAccess, 'text' | 'format'>,
  keepBy: { by: bigint; capped: boolean } | null = null,
  source: PaySource = 'wallet',
): Promise<RepayReview> {
  const account = own.account;
  const r = <T>(fn: (c: PublicClient) => Promise<T>) => own.read(fn).then((x) => x.value);
  const facts = await r((c) => readLoanFacts(c, diamond, loanId, { step: ORDER_STEP.RepaidInFull, by: account }));
  const { loan } = facts;
  const cap = fullCap(facts);
  const payoff = await r(async (c): Promise<Payoff> => {
    const fresh = await readPayoff(c, diamond, loanId, cap);
    if (keepBy === null) return fresh;
    const keep = keepBy.capped || keepBy.by >= fresh.chainNow + BigInt(PAYOFF_MIN_LEAD_SECONDS);
    if (!keep) return fresh;
    const atBy = keepBy.by === fresh.by ? fresh.atBy : await readPayoffAt(c, diamond, loanId, keepBy.by);
    return { ...fresh, by: keepBy.by, atBy };
  });
  const capped = cap !== null && payoff.by === cap;
  const asset = loan.principalAsset;
  const [balance, allowance] = await r((c) =>
    Promise.all([
      c.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
      c.readContract({ address: asset, abi: erc20Abi, functionName: 'allowance', args: [account, diamond] }),
    ]),
  );
  // The allowance is set to exactly the reviewed maximum whichever way it
  // stands, lowered as well as raised: `repayLoan` takes no maximum of its
  // own, so a larger standing approval would let a late confirmation take
  // more than the review states.
  const approvalSteps = (await allowanceSteps({ accepts: (amount) => r((c) => tokenAcceptsApproval(c, asset, account, diamond, amount)) }, allowance, payoff.atBy)).length;
  const vault =
    loan.assetType === 0 && facts.borrowerHolder !== null && facts.borrowerHolder.toLowerCase() === account.toLowerCase()
      ? await r((c) => readVaultPayFacts(c, diamond, loanId, account, asset))
      : null;
  const readAt = Date.now();
  const verdict = repayVerdict(
    {
      status: loan.status,
      assetType: loan.assetType,
      recordedLender: loan.lender,
      lenderHolder: facts.lenderHolder,
      graceEnd: facts.graceEnd,
      repayWindow: facts.repayWindow,
      chainNow: payoff.chainNow,
      borrowerLock: facts.borrowerLock,
      swapOrderDead: facts.swapOrderDead,
      orderGivesWay: facts.orderGivesWay,
    },
    account,
    copy,
    readAt,
  );
  return {
    identity,
    loanId,
    loan,
    lenderHolder: facts.lenderHolder,
    borrowerHolder: facts.borrowerHolder,
    graceEnd: facts.graceEnd,
    repayWindow: facts.repayWindow,
    maturity: facts.maturity,
    borrowerLock: facts.borrowerLock,
    swapOrderDead: facts.swapOrderDead,
    orderGivesWay: facts.orderGivesWay,
    refinance: facts.refinance,
    payoff,
    capped,
    balance,
    allowance,
    approvalSteps,
    source,
    vault,
    verdict,
    readAt,
  };
}

/** #4211 — whether the vault can pay this repayment now, and if not, why. */
export function repayVaultAvailability(r: RepayReview, account: Hex): VaultPayAvailability {
  return vaultPayAvailability({
    step: 'repay',
    payer: account,
    assetType: r.loan.assetType,
    holder: r.borrowerHolder,
    storedBorrower: r.loan.borrower,
    facts: r.vault ?? { blocker: null, spendable: null },
    need: r.payoff.now,
  });
}

/** Whether the connected wallet holds the borrower position: a payment by
 *  anyone else gives them no right to the collateral. */
export function paysAsBorrower(r: RepayReview, account: Hex): boolean {
  return r.borrowerHolder?.toLowerCase() === account.toLowerCase();
}

/** Every field of the loan record the receipt states (repayReceipt): a
 *  change to any of them, such as a partial withdrawal lowering the
 *  collateral, reopens the review. One list, so a row added to the receipt
 *  is compared by adding its field here. */
export const STATED_LOAN_FIELDS = [
  'status',
  'principal',
  'principalAsset',
  'useFullTermInterest',
  'collateralAsset',
  'collateralAssetType',
  'collateralAmount',
  'collateralTokenId',
  'collateralQuantity',
  'borrowerTokenId',
] as const satisfies readonly (keyof LoanDetails)[];

/** Whether a loan date moved against the payer: sooner, or to or from unread.
 *  A date that moves later is not a change to confirm: every second of a
 *  pause moves both dates by a second, and repaying stays open meanwhile. */
export const dateSooner = (a: bigint | null, b: bigint | null): boolean => (a === null || b === null ? a !== b : b < a);

/** What a re-read found changed, in words, or null when nothing the payer
 *  agreed to moved. Figures that move by themselves are restated and never
 *  asked again: the payoff now grows by the second, and the transaction can
 *  take no more than the approved figure at the kept moment, so only a higher
 *  one counts. Who holds the lender side is restated too: the protocol pays
 *  whoever holds it, and the payer's debt and cost are the same. */
export function changedBetween(a: RepayReview, b: RepayReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (STATED_LOAN_FIELDS.some((k) => a.loan[k] !== b.loan[k])) return text('repay.changedLoan');
  if (
    a.borrowerHolder !== b.borrowerHolder ||
    a.borrowerLock !== b.borrowerLock ||
    a.swapOrderDead !== b.swapOrderDead ||
    a.orderGivesWay !== b.orderGivesWay ||
    dateSooner(a.graceEnd, b.graceEnd) ||
    dateSooner(a.maturity, b.maturity) ||
    a.refinance?.offerId !== b.refinance?.offerId ||
    a.refinance?.live !== b.refinance?.live
  )
    return text('repay.changedHolders');
  if (b.payoff.by < a.payoff.by || b.payoff.atBy > a.payoff.atBy) return text('repay.changedPayoff');
  if (a.source !== b.source) return text('vaultPay.changed');
  if (a.source === 'vault') {
    if (a.loan.borrower !== b.loan.borrower || !sameVaultPay(a.vault, b.vault, b.payoff.now)) return text('vaultPay.changed');
  } else if (a.allowance !== b.allowance || a.approvalSteps !== b.approvalSteps || a.balance < a.payoff.now !== b.balance < b.payoff.now) return text('repay.changedFunds');
  if (a.repayWindow !== b.repayWindow || a.verdict.state !== b.verdict.state || a.verdict.refusals[0]?.code !== b.verdict.refusals[0]?.code) return text('repay.changedVerdict');
  return null;
}

/** What stops the review here, in words (empty when nothing does): the
 *  verdict's own refusal, then, from the wallet, a balance short of the
 *  payoff now, or, from the vault, why the vault cannot pay it now.
 *  `amountText` states an amount of the lending asset. */
export function reviewBlockers(r: RepayReview, account: Hex, copy: Pick<CopyAccess, 'text' | 'format'>, amountText: (v: bigint) => string): string[] {
  if (r.verdict.state !== 'open') return [r.verdict.refusals[0]?.reason ?? ''];
  if (r.source === 'vault') {
    const note = vaultPayNote(repayVaultAvailability(r, account), copy, amountText);
    return note === null ? [] : [note];
  }
  if (r.balance < r.payoff.now) return [copy.format('repay.short', { amount: amountText(r.payoff.now - r.balance) })];
  return [];
}

/**
 * #3769 — a payer who does not hold the borrower position repays only for
 * the holder the loan page named to them (and they confirmed, where the
 * position had moved). `named` is that holder; `undefined` when the page
 * named none because the reader is no such payer. A review whose holder,
 * read from the chain, is not the one named stops the payment until the
 * page names the new holder.
 */
export function payerHolderBlocker(r: RepayReview, account: Hex, named: Hex | null | undefined): 'unconfirmed' | 'changed' | null {
  if (named === undefined || paysAsBorrower(r, account)) return null;
  if (named === null) return 'unconfirmed';
  if (r.borrowerHolder === null || r.borrowerHolder.toLowerCase() !== named.toLowerCase()) return 'changed';
  return null;
}

/** The wallet prompts the repayment takes: the approval's steps, then the
 *  repayment; from the vault, the repayment alone. */
export function promptCount(r: RepayReview): number {
  return r.source === 'vault' ? 1 : r.approvalSteps + 1;
}

/** The prompts that may follow a repayment that took effect, to put back
 *  what it did not use of the approval: none when no approval was made;
 *  two on a token that needs a step to zero first (only when going back to
 *  a non-zero allowance, so "up to"); otherwise one. */
export function putBackPromptCount(r: RepayReview): number {
  if (r.source === 'vault') return 0;
  return putBackPrompts(r.approvalSteps);
}
