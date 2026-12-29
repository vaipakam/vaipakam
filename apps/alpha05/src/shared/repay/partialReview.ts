/**
 * LN-22 / LN-64 — what a partial repayment's review stands on, read in one
 * go through the wallet's connection: the loan and its holders, dates and
 * locks (shared with the full repayment, readLoanFacts), whether a refinance
 * request is live, the protocol's minimum part for the lending asset, the
 * current interest period, the protocol's payoff now and a short while ahead,
 * and the wallet's balance and allowance.
 *
 * What a partial repayment takes is the principal part chosen plus the
 * interest accrued since the loan's interest clock last started (net of any
 * periodic credit). No view returns that interest ahead of the call (#3299),
 * so the review states it from the protocol's own settlement figure: the
 * payoff less the principal. That is exactly the partial's interest on a
 * pro-rata loan up to its due date; on a full-term loan it also carries the
 * remaining term's minimum, and past the due date a late fee, neither of
 * which a partial charges, so there it is an upper bound and the review says
 * so. The approval is sized to the bound at the moment ahead; what the
 * payment does not use is put back, and the outcome is measured.
 */
import { sameVaultPay, vaultPayAvailability, type PaySource, type VaultPayAvailability, type VaultPayFacts } from '@vaipakam/lib/vaultPay';
import { erc20Abi, type Abi, type PublicClient } from 'viem';
import { ConfigFacetABI, RepayPeriodicFacetABI, RiskFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { checkPartialAmount, partialRepayVerdict, type AmountCheck } from '../eligibility/partialRepay';
import type { Verdict } from '../eligibility/types';
import type { LoanDetails, PeriodSchedule } from '../positions/loanView';
import { allowanceSteps } from '../tx/approval';
import { putBackPrompts } from './approvalCap';
import { tokenAcceptsApproval } from '../offers/reads';
import { readPayoff, readPayoffAt, type Payoff } from './payoff';
import { dateSooner, PAYOFF_MIN_LEAD_SECONDS, readLoanFacts } from './repayReview';
import { answerOrNull } from '../reads/answer';
import { readVaultPayFacts, vaultPayNote } from '../vault/vaultPay';
import { readRepaidChange, type RiskChange } from '../risk/riskChange';
import { partCap } from './window';
import type { RepayWindow } from '../eligibility/repay';
import { ORDER_STEP } from '../positions/positionNft';

type Hex = `0x${string}`;

const CONFIG = ConfigFacetABI as Abi;
const PERIODIC = RepayPeriodicFacetABI as Abi;
const RISK = RiskFacetABI as Abi;
const BPS = 10_000n;

export interface PartialReview {
  identity: string;
  loanId: bigint;
  loan: LoanDetails;
  lenderHolder: Hex | null;
  borrowerHolder: Hex | null;
  graceEnd: bigint | null;
  /** Whether the protocol takes a repayment now, by its own answer; null
   *  when unread. */
  repayWindow: RepayWindow | null;
  /** The effective due date; null when unread. */
  maturity: bigint | null;
  borrowerLock: number | null;
  /** #4245 — whether the pending swap-to-repay order can no longer fill;
   *  null when none is pending or unread. */
  swapOrderDead: boolean | null;
  /** Whether the pending order comes down for this step (true) or refuses it
   *  (false); null when none is pending or it was not read. */
  orderGivesWay: boolean | null;
  refinanceLive: boolean | null;
  /** The principal part chosen. */
  amount: bigint;
  /** The protocol's minimum part for this loan now (`principal ×
   *  minPartialBps`, never below one unit); null when unread. */
  floor: bigint | null;
  amountCheck: AmountCheck;
  /** #4531 — the health factor and loan-to-value now, and what the part
   *  leaves; each null when unread or when the protocol gives the loan none. */
  risk: { healthFactor: bigint | null; ltvBps: bigint | null; change: RiskChange | null };
  payoff: Payoff;
  capped: boolean;
  /** The interest the partial charges, now and at `payoff.by`, from the
   *  protocol's settlement figure (payoff less principal). */
  interestNow: bigint;
  interestBy: bigint;
  /** Whether those figures are exactly the partial's interest (a pro-rata
   *  loan, both moments at or before its due date) rather than an upper
   *  bound. */
  interestExact: boolean;
  /** What leaves the wallet at most, and what the approval reaches. */
  totalBy: bigint;
  /** The current interest period (`previewPeriodicSettle`); null for a loan
   *  with no schedule or when unread (`periodUnread`). */
  period: PeriodSchedule | null;
  periodUnread: boolean;
  balance: bigint;
  allowance: bigint;
  approvalSteps: number;
  /** #4211 — where the payment comes from, as the payer chose. */
  source: PaySource;
  /** #4211 — the vault's side, read only for an ERC-20 loan whose borrower
   *  side the payer holds; null otherwise. */
  vault: VaultPayFacts | null;
  verdict: Verdict;
  readAt: number;
}

/** The protocol's minimum part: the same product `repayPartial` compares
 *  against, and at least one unit, since it refuses nothing at all. */
export function minimumPart(principal: bigint, minPartialBps: bigint): bigint {
  const floor = (principal * minPartialBps) / BPS;
  return floor > 0n ? floor : 1n;
}

/** The protocol's minimum part for a loan, read on its own for the amount
 *  form; null when unread. */
export async function readPartialFloor(c: PublicClient, diamond: Hex, asset: Hex, principal: bigint): Promise<bigint | null> {
  const p = (await answerOrNull(c.readContract({ address: diamond, abi: CONFIG, functionName: 'getAssetRiskParams', args: [asset] }))) as { minPartialBps: bigint } | null;
  return p === null ? null : minimumPart(principal, BigInt(p.minPartialBps));
}

export async function readPartialReview(
  own: OwnStateClient,
  diamond: Hex,
  loanId: bigint,
  amount: bigint,
  identity: string,
  copy: Pick<CopyAccess, 'text' | 'format'>,
  keepBy: { by: bigint; capped: boolean } | null = null,
  source: PaySource = 'wallet',
): Promise<PartialReview> {
  const account = own.account;
  const r = <T>(fn: (c: PublicClient) => Promise<T>) => own.read(fn).then((x) => x.value);
  const facts = await r((c) => readLoanFacts(c, diamond, loanId, { step: ORDER_STEP.RepaidInPart, by: account }));
  const { loan } = facts;
  const scheduled = loan.periodicInterestCadence !== 0;
  const [risk, periodic] = await r((c) =>
    Promise.all([
      c.readContract({ address: diamond, abi: CONFIG, functionName: 'getAssetRiskParams', args: [loan.principalAsset] }).then(
        (p) => p as { minPartialBps: bigint },
        () => null,
      ),
      scheduled
        ? c.readContract({ address: diamond, abi: PERIODIC, functionName: 'previewPeriodicSettle', args: [loanId] }).then(
            (p) => p as readonly [number, bigint, bigint, bigint, bigint, bigint, boolean],
            () => null,
          )
        : Promise.resolve(null),
    ]),
  );
  // Stated figures only: a failed read never blocks a repayment.
  const figures = await r(async (c) => {
    const figure = (functionName: string) =>
      (c.readContract({ address: diamond, abi: RISK, functionName, args: [loanId] }) as Promise<bigint>).catch(() => null);
    const [healthFactor, ltvBps] = await Promise.all([figure('calculateHealthFactor'), figure('calculateLTV')]);
    const change = await readRepaidChange(c, diamond, loan, { healthFactor, ltvBps }, loan.principal - amount).catch(() => null);
    return { healthFactor, ltvBps, change };
  });
  const floor = risk ? minimumPart(loan.principal, BigInt(risk.minPartialBps)) : null;
  const cap = partCap(facts);
  const payoff = await r(async (c): Promise<Payoff> => {
    const fresh = await readPayoff(c, diamond, loanId, cap);
    if (keepBy === null) return fresh;
    const keep = keepBy.capped || keepBy.by >= fresh.chainNow + BigInt(PAYOFF_MIN_LEAD_SECONDS);
    if (!keep) return fresh;
    const atBy = keepBy.by === fresh.by ? fresh.atBy : await readPayoffAt(c, diamond, loanId, keepBy.by);
    return { ...fresh, by: keepBy.by, atBy };
  });
  const capped = cap !== null && payoff.by === cap;
  const over = (v: bigint) => (v > loan.principal ? v - loan.principal : 0n);
  const interestNow = over(payoff.now);
  const interestBy = over(payoff.atBy);
  const interestExact = !loan.useFullTermInterest && facts.maturity !== null && payoff.by <= facts.maturity;
  const totalBy = amount + interestBy;
  const asset = loan.principalAsset;
  const [balance, allowance] = await r((c) =>
    Promise.all([
      c.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
      c.readContract({ address: asset, abi: erc20Abi, functionName: 'allowance', args: [account, diamond] }),
    ]),
  );
  // Exactly the reviewed maximum, lowered as well as raised: `repayPartial`
  // takes no maximum of its own, and the interest it adds grows (approvalCap).
  const approvalSteps = (await allowanceSteps({ accepts: (v) => r((c) => tokenAcceptsApproval(c, asset, account, diamond, v)) }, allowance, totalBy)).length;
  const vault =
    loan.assetType === 0 && facts.borrowerHolder !== null && facts.borrowerHolder.toLowerCase() === account.toLowerCase()
      ? await r((c) => readVaultPayFacts(c, diamond, loanId, account, asset))
      : null;
  const readAt = Date.now();
  const verdict = partialRepayVerdict(
    {
      status: loan.status,
      assetType: loan.assetType,
      allowsPartialRepay: loan.allowsPartialRepay,
      borrowerHolder: facts.borrowerHolder,
      graceEnd: facts.graceEnd,
      repayWindow: facts.repayWindow,
      chainNow: payoff.chainNow,
      borrowerLock: facts.borrowerLock,
      swapOrderDead: facts.swapOrderDead,
      orderGivesWay: facts.orderGivesWay,
      refinanceLive: facts.refinance ? facts.refinance.live : null,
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
    risk: figures,
    borrowerLock: facts.borrowerLock,
    swapOrderDead: facts.swapOrderDead,
    orderGivesWay: facts.orderGivesWay,
    refinanceLive: facts.refinance ? facts.refinance.live : null,
    amount,
    floor,
    amountCheck: checkPartialAmount(amount, loan.principal, floor),
    payoff,
    capped,
    interestNow,
    interestBy,
    interestExact,
    totalBy,
    period: periodic
      ? {
          cadence: Number(periodic[0]),
          periodEndAt: periodic[1],
          graceEndsAt: periodic[2],
          expected: periodic[3],
          paid: periodic[4],
          shortfall: periodic[5],
          canSettleNow: periodic[6],
        }
      : null,
    periodUnread: scheduled && periodic === null,
    balance,
    allowance,
    approvalSteps,
    source,
    vault,
    verdict,
    readAt,
  };
}

/** #4211 — what the vault must cover for this part now: the part and its
 *  interest where that figure is exact, else the part alone (the interest
 *  is then an upper bound, stated as unproven, as from the wallet). */
export function partialVaultNeed(r: Pick<PartialReview, 'amount' | 'interestNow' | 'interestExact'>): bigint {
  return r.interestExact ? r.amount + r.interestNow : r.amount;
}

/** #4211 — whether the vault can pay this part now, and if not, why. */
export function partialVaultAvailability(r: PartialReview, account: Hex): VaultPayAvailability {
  return vaultPayAvailability({
    step: 'repay',
    payer: account,
    assetType: r.loan.assetType,
    holder: r.borrowerHolder,
    storedBorrower: r.loan.borrower,
    facts: r.vault ?? { blocker: null, spendable: null },
    need: partialVaultNeed(r),
  });
}

/** Every field of the loan record the partial receipt states or rests on
 *  (partialReceipt): a change to any reopens the review. One list, as the
 *  full repayment's `STATED_LOAN_FIELDS`. */
export const PARTIAL_STATED_LOAN_FIELDS = ['status', 'principal', 'principalAsset', 'useFullTermInterest', 'allowsPartialRepay'] as const satisfies readonly (keyof LoanDetails)[];

/** What a re-read found changed, in words, or null. The rules are the
 *  full repayment's (`changedBetween`): interest now, a date that moves later
 *  and the lender side's holder are restated, not asked again. */
export function partialChanged(a: PartialReview, b: PartialReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (PARTIAL_STATED_LOAN_FIELDS.some((k) => a.loan[k] !== b.loan[k]) || a.floor !== b.floor || dateSooner(a.maturity, b.maturity)) return text('repay.changedLoan');
  if (
    a.borrowerHolder !== b.borrowerHolder ||
    a.borrowerLock !== b.borrowerLock ||
    a.swapOrderDead !== b.swapOrderDead ||
    a.orderGivesWay !== b.orderGivesWay ||
    dateSooner(a.graceEnd, b.graceEnd) ||
    a.refinanceLive !== b.refinanceLive
  )
    return text('repay.changedHolders');
  if (b.payoff.by < a.payoff.by || b.interestBy > a.interestBy) return text('repay.changedPayoff');
  if (periodChanged(a, b)) return text('partial.changedPeriod');
  if (a.source !== b.source) return text('vaultPay.changed');
  if (a.source === 'vault') {
    if (a.loan.borrower !== b.loan.borrower || !sameVaultPay(a.vault, b.vault, partialVaultNeed(b))) return text('vaultPay.changed');
  } else if (a.allowance !== b.allowance || a.approvalSteps !== b.approvalSteps || partialFunds(a) !== partialFunds(b)) return text('repay.changedFunds');
  if (a.repayWindow !== b.repayWindow || a.verdict.state !== b.verdict.state || a.verdict.refusals[0]?.code !== b.verdict.refusals[0]?.code) return text('repay.changedVerdict');
  return null;
}

/** Whether the interest period moved on, or what counts toward it did. A
 *  running pause moves the same period's end later each block, and what the
 *  period owes with it: those are restated, not asked again. */
function periodChanged(a: PartialReview, b: PartialReview): boolean {
  if (a.period === null || b.period === null) return a.period !== b.period;
  if (a.loan.lastPeriodicInterestSettledAt !== b.loan.lastPeriodicInterestSettledAt || a.period.cadence !== b.period.cadence) return true;
  if (dateSooner(a.period.periodEndAt, b.period.periodEndAt)) return true;
  const sameEnd = a.period.periodEndAt === b.period.periodEndAt;
  if (sameEnd) return a.period.paid !== b.period.paid || a.period.expected !== b.period.expected;
  // What counts toward a period stops at what it owes, so a period paid in
  // full follows the figure that grows.
  return a.period.paid !== b.period.paid && a.period.paid !== a.period.expected;
}

/** Whether the wallet covers the payment now: 'short' only where a
 *  shortfall is proven (below the part alone, or below the part plus an
 *  exact interest figure); 'unproven' where only the interest upper bound
 *  exceeds the balance, since `repayPartial` charges just the accrued
 *  interest, so the dry run before the wallet opens decides; else 'enough'. */
export type PartialFunds = 'enough' | 'unproven' | 'short';
export function partialFunds(r: Pick<PartialReview, 'balance' | 'amount' | 'interestNow' | 'interestExact'>): PartialFunds {
  if (r.balance >= r.amount + r.interestNow) return 'enough';
  return r.interestExact || r.balance < r.amount ? 'short' : 'unproven';
}

/** What stops the review (empty when nothing does): the verdict's refusal,
 *  the amount, or a proven shortfall (partialFunds). */
export function partialBlockers(r: PartialReview, account: Hex, copy: Pick<CopyAccess, 'text' | 'format'>, amountText: (v: bigint) => string): string[] {
  if (r.verdict.state !== 'open') return [r.verdict.refusals[0]?.reason ?? ''];
  const check = r.amountCheck;
  if (!check.ok) return [amountSentence(check.why, r.loan.principal, r.floor, copy, amountText)];
  if (r.source === 'vault') {
    const note = vaultPayNote(partialVaultAvailability(r, account), copy, amountText);
    return note === null ? [] : [note];
  }
  if (partialFunds(r) !== 'short') return [];
  return r.interestExact
    ? [copy.format('partial.short', { amount: amountText(r.amount + r.interestNow - r.balance) })]
    : [copy.format('partial.shortPart', { amount: amountText(r.amount - r.balance) })];
}

/** The sentence for an amount the protocol would refuse, shared by the
 *  form and the review. */
export function amountSentence(
  why: Exclude<AmountCheck, { ok: true }>['why'],
  principal: bigint,
  floor: bigint | null,
  copy: Pick<CopyAccess, 'text' | 'format'>,
  amountText: (v: bigint) => string,
): string {
  switch (why) {
    case 'zero':
      return copy.text('partial.amountZero');
    case 'whole':
      return copy.format('partial.amountWhole', { amount: amountText(principal) });
    case 'floor-unread':
      return copy.text('partial.floorUnread');
    case 'below-floor':
      return copy.format('partial.amountBelowFloor', { amount: amountText(floor ?? 0n) });
  }
}

export function partialPromptCount(r: PartialReview): number {
  return r.source === 'vault' ? 1 : r.approvalSteps + 1;
}

/** The prompts that may follow a payment that took effect, to put back what
 *  it did not use of the approval (as the full repayment's
 *  `putBackPromptCount`). */
export function partialPutBackPromptCount(r: PartialReview): number {
  if (r.source === 'vault') return 0;
  return putBackPrompts(r.approvalSteps);
}
