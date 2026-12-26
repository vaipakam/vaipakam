/**
 * #4428 part 2 — the steps a party may run themselves that move no sale:
 *
 *  - `payments` — `StandingInstructionFacet.runPayments(borrowingId)`, the
 *    borrowing's one payment walk: interest drawn from the borrower's payment
 *    reserve at each period's end, a repayment at the due date. DATED: due
 *    from the earliest `fellDueAt` the protocol's plan lists for this loan,
 *    and offered once overdue (the pass's interval plus the margin, on the
 *    chain's clock).
 *  - `deduct` — `RepayPeriodicFacet.autoDeductDaily(loanId)`, an NFT
 *    rental's daily rent from the prepaid amount. DATED: due a day after the
 *    last deduction, offered once overdue.
 *  - `topUp` — `StandingInstructionFacet.runCollateralTopUp(borrowingId)`,
 *    collateral moved from the borrower's collateral reserve when a health
 *    factor falls below their own trigger. NOT DATED: a condition has no
 *    "due since" on chain, so (design ruling on #4428 part 2) it is offered
 *    as soon as the protocol's plan says a run would move something now,
 *    only to the borrower position holder whose instruction it is, and is
 *    never called late. A skip the plan reports is shown as the reason, with
 *    no button.
 *
 * Every figure is the protocol's own plan (`getBorrowingReserve`, which
 * runs the same plan the walks run), read at one block; the dry run is the
 * last word, and the send re-reads both and sends nothing when the step is
 * no longer due. The caller is paid nothing: the wallet pays the gas.
 */
import { formatUnits, parseEventLogs, zeroAddress, type Abi, type Log, type PublicClient } from 'viem';
import {
  BorrowingFacetABI,
  LoanFacetABI,
  RepayPeriodicFacetABI,
  SettlementLegFacetABI,
  StandingInstructionFacetABI,
  StandingInstructionPlanFacetABI,
  TreasuryParkFacetABI,
  VPFIDiscountFacetABI,
} from '@vaipakam/contracts/abis';
import { TOP_UP_RUN_EVENTS, topUpRunMoved } from '@vaipakam/lib/basketTopUpRead';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { ASSET_ERC20, LOAN_STATUS_ACTIVE } from '../positions/model';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { askThrough } from '../tx/simulate';
import type { LegOutcome } from '../tx/outcome';
import { isOverdue } from './steps';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const STANDING = StandingInstructionFacetABI as Abi;
const PLAN = StandingInstructionPlanFacetABI as Abi;
const BORROWING = BorrowingFacetABI as Abi;
const LOAN = LoanFacetABI as Abi;
const PERIODIC = RepayPeriodicFacetABI as Abi;
const SETTLEMENT_LEG = SettlementLegFacetABI as Abi;
const TREASURY_PARK = TreasuryParkFacetABI as Abi;
const VPFI_DISCOUNT = VPFIDiscountFacetABI as Abi;

export const ONE_DAY = 86_400n;

/** The steps this module offers. */
export type StandingStep = 'payments' | 'deduct' | 'topUp';

/** The instruction numbers the plan and the skip event use. */
export const INSTRUCTION_TOP_UP = 1;
export const INSTRUCTION_PAY_INTEREST = 2;
export const INSTRUCTION_REPAY_AT_DUE = 3;

export interface PaymentItem {
  loanId: bigint;
  /** 2 interest, 3 repayment. */
  kind: number;
  fellDueAt: bigint;
  amount: bigint;
}

export interface TopUpItem {
  loanId: bigint;
  healthFactor: bigint;
  amount: bigint;
}

export interface WalkSkip {
  loanId: bigint;
  reason: number;
  missing: bigint;
  instruction: number;
}

/** The borrowing this loan counts in, and what each walk would move now. */
export interface StandingPlan {
  borrowingId: bigint;
  owner: Hex;
  paymentAsset: Hex;
  collateralAsset: Hex;
  /** The reason every step would record for the whole borrowing now (its
   *  owner's account is locked or replaced); 0 = none. */
  accountSkip: number;
  topUpSet: boolean;
  /** #4582 — the owner's instructions on the borrowing. */
  payInterest: boolean;
  repayAtDue: boolean;
  /** #4582 — the owner's two reserves for the borrowing: the ones the
   *  walks spend (the plan draws on the owner's, whoever reads). */
  paymentReserve: bigint;
  collateralReserve: bigint;
  payments: readonly PaymentItem[];
  paymentSkips: readonly WalkSkip[];
  topUps: readonly TopUpItem[];
  topUpSkips: readonly WalkSkip[];
}

/** An NFT rental's next daily deduction, from the loan's own record. */
export interface RentalDay {
  dueAt: bigint;
  /** The daily rent (`loan.principal` on a rental). */
  dayFee: bigint;
  prepay: bigint;
  asset: Hex;
  daysLeft: bigint;
}

/** What one block says about this loan's plain steps. */
export interface StandingRead {
  loanId: bigint;
  /** The block's time; null when it could not be read (nothing is then
   *  called overdue). */
  chainNow: bigint | null;
  /** null when the loan counts in no borrowing. */
  plan: StandingPlan | null;
  /** null when the loan is not a running rental. */
  rental: RentalDay | null;
}

type RentalFields = Pick<LoanDetails, 'id' | 'assetType' | 'status' | 'startTime' | 'durationDays' | 'principal' | 'prepayAmount' | 'prepayAsset' | 'lastDeductTime'>;

/** The rental's next deduction, or null when none can come: not a running
 *  rental, a clock behind its start, or every day already deducted. */
export function rentalDay(l: RentalFields): RentalDay | null {
  if (l.assetType === ASSET_ERC20 || l.status !== LOAN_STATUS_ACTIVE) return null;
  if (l.lastDeductTime < l.startTime) return null;
  const consumed = (l.lastDeductTime - l.startTime) / ONE_DAY;
  const daysLeft = consumed >= l.durationDays ? 0n : l.durationDays - consumed;
  if (daysLeft === 0n) return null;
  return { dueAt: l.lastDeductTime + ONE_DAY, dayFee: l.principal, prepay: l.prepayAmount, asset: l.prepayAsset, daysLeft };
}

type RawView = {
  owner: Hex;
  paymentAsset: Hex;
  paymentReserve: bigint;
  collateralAsset: Hex;
  collateralReserve: bigint;
  accountSkipNow: number;
  instructions: { topUpTriggerHf: bigint | number; payInterest: boolean; repayAtDue: boolean };
  topUpsNow: readonly TopUpItem[];
  topUpSkipsNow: readonly WalkSkip[];
  paymentsNow: readonly PaymentItem[];
  paymentSkipsNow: readonly WalkSkip[];
};

/** Reads the loan, its borrowing's plan and the block's time, at one block. */
export async function readStanding(c: PublicClient, diamond: Hex, loanId: bigint, blockNumber?: bigint): Promise<StandingRead> {
  const at = blockNumber ?? (await c.getBlockNumber({ cacheTime: 0 }));
  const read = <T>(abi: Abi, functionName: string, args: readonly unknown[]) => c.readContract({ address: diamond, abi, functionName, args, blockNumber: at }) as Promise<T>;
  const [loan, borrowingId, chainNow] = await Promise.all([
    read<LoanDetails>(LOAN, 'getLoanDetails', [loanId]),
    read<bigint>(BORROWING, 'borrowingOf', [loanId]),
    c.getBlock({ blockNumber: at }).then(
      (b) => b.timestamp,
      () => null,
    ),
  ]);
  let plan: StandingPlan | null = null;
  if (borrowingId !== 0n) {
    // The plan does not depend on the holder asked for; only the reserve
    // figures do. The walks spend the owner's reserves, so those are read
    // for the owner, at the same block.
    const first = await read<RawView>(PLAN, 'getBorrowingReserve', [borrowingId, zeroAddress]);
    const v = BigInt(first.owner) === 0n ? first : await read<RawView>(PLAN, 'getBorrowingReserve', [borrowingId, first.owner]);
    if (BigInt(v.owner) !== 0n)
      plan = {
        borrowingId,
        owner: v.owner,
        paymentAsset: v.paymentAsset,
        collateralAsset: v.collateralAsset,
        accountSkip: Number(v.accountSkipNow),
        topUpSet: BigInt(v.instructions.topUpTriggerHf) !== 0n,
        payInterest: Boolean(v.instructions.payInterest),
        repayAtDue: Boolean(v.instructions.repayAtDue),
        paymentReserve: BigInt(v.paymentReserve),
        collateralReserve: BigInt(v.collateralReserve),
        payments: v.paymentsNow.map((p) => ({ loanId: p.loanId, kind: Number(p.kind), fellDueAt: BigInt(p.fellDueAt), amount: p.amount })),
        paymentSkips: v.paymentSkipsNow.map(skip),
        topUps: v.topUpsNow.map((t) => ({ loanId: t.loanId, healthFactor: t.healthFactor, amount: t.amount })),
        topUpSkips: v.topUpSkipsNow.map(skip),
      };
  }
  return { loanId, chainNow, plan, rental: rentalDay(loan) };
}

function skip(s: WalkSkip): WalkSkip {
  return { loanId: s.loanId, reason: Number(s.reason), missing: s.missing, instruction: Number(s.instruction) };
}

/** Who is reading: the account, and whether it holds either position or
 *  the borrower position. */
export interface Reader {
  account: Hex;
  party: boolean;
  borrowerHolder: Hex | null;
}

/** What the loan's page shows for the plain steps now. */
export type StandingOffer =
  /** Overdue payments for this loan; the walk pays every payment it lists. */
  | { step: 'payments'; dueAt: bigint }
  /** An overdue daily rental deduction. */
  | { step: 'deduct'; dueAt: bigint }
  /** The plan would top this loan up now. */
  | { step: 'topUp' }
  /** The plan would skip this loan's top-up: the reason, no button. */
  | { step: 'topUpSkipped'; reason: number };

const same = (a: Hex | null, b: Hex) => a !== null && a.toLowerCase() === b.toLowerCase();

/** The earliest moment a payment for this loan fell due, or null. */
export function paymentsDueAt(r: StandingRead): bigint | null {
  const mine = r.plan?.payments.filter((p) => p.loanId === r.loanId) ?? [];
  return mine.length === 0 ? null : mine.reduce((m, p) => (p.fellDueAt < m ? p.fellDueAt : m), mine[0]!.fellDueAt);
}

export function standingOffers(r: StandingRead, who: Reader): StandingOffer[] {
  const out: StandingOffer[] = [];
  if (who.party) {
    const due = paymentsDueAt(r);
    if (due !== null && isOverdue('payments', due, r.chainNow)) out.push({ step: 'payments', dueAt: due });
    if (r.rental !== null && r.rental.prepay >= r.rental.dayFee && isOverdue('deduct', r.rental.dueAt, r.chainNow)) out.push({ step: 'deduct', dueAt: r.rental.dueAt });
  }
  // The top-up is the borrower's own instruction: offered only to the
  // borrower position holder who owns the borrowing.
  const p = r.plan;
  if (p !== null && p.topUpSet && same(who.borrowerHolder, who.account) && same(p.owner, who.account)) {
    const skipped = p.topUpSkips.find((s) => s.loanId === r.loanId);
    if (p.accountSkip !== 0) out.push({ step: 'topUpSkipped', reason: p.accountSkip });
    else if (p.topUps.some((t) => t.loanId === r.loanId)) out.push({ step: 'topUp' });
    else if (skipped) out.push({ step: 'topUpSkipped', reason: skipped.reason });
  }
  return out;
}

/** Whether the step is still due in a fresh read: the send's last check. */
export function stillDue(step: StandingStep, r: StandingRead): boolean {
  if (step === 'payments') {
    const due = paymentsDueAt(r);
    return due !== null && isOverdue('payments', due, r.chainNow);
  }
  if (step === 'deduct') return r.rental !== null && r.rental.prepay >= r.rental.dayFee && isOverdue('deduct', r.rental.dueAt, r.chainNow);
  return r.plan !== null && r.plan.accountSkip === 0 && r.plan.topUps.some((t) => t.loanId === r.loanId);
}

/** The skip reasons `LibStandingInstructions` names, in words. */
const SKIP_KEY: Readonly<Record<number, CopyKey>> = {
  1: 'runYourself.skipHolderChanged',
  2: 'runYourself.skipReserveEmpty',
  3: 'runYourself.skipReserveShort',
  4: 'runYourself.skipLoanBusy',
  5: 'runYourself.skipPriceUnavailable',
  6: 'runYourself.skipPaused',
  7: 'runYourself.skipAccountLocked',
  8: 'runYourself.skipNotConsolidated',
  9: 'runYourself.skipLegRefused',
  10: 'runYourself.skipSanctioned',
  11: 'runYourself.skipNotCalm',
  12: 'runYourself.skipNoCheckpoint',
  13: 'runYourself.skipCannotCover',
  14: 'runYourself.skipTopUpFirst',
  15: 'runYourself.skipNewlyHeld',
};

/** The skip that names its shortfall: the payment reserve short of a
 *  repayment (`LibStandingInstructions.SKIP_RESERVE_SHORT`). */
export const SKIP_RESERVE_SHORT = 3;
/** The skip for a reserve with nothing in it. */
export const SKIP_RESERVE_EMPTY = 2;

/** A skip's reason in words. `missing` is the amount the protocol says the
 *  reserve lacks, already formatted; it is stated for a short reserve, and
 *  the plain reason is kept when none is given (the protocol reports a
 *  shortfall only for a repayment). */
export function skipText(reason: number, copy: Pick<CopyAccess, 'text' | 'format'>, missing?: string | null): string {
  if (reason === SKIP_RESERVE_SHORT && missing) return copy.format('runYourself.skipReserveShortBy', { amount: missing });
  const key = SKIP_KEY[reason];
  return key ? copy.text(key) : copy.format('runYourself.skipOther', { code: String(reason) });
}

/** What the protocol's plan says about this borrowing's reserves now, for
 *  the facts the loan's page states (#4582). Only steps that can run now are
 *  sized by the protocol; a later payment or top-up has no figure yet. */
export interface ReserveFacts {
  paymentAsset: Hex;
  collateralAsset: Hex;
  paymentReserve: bigint;
  collateralReserve: bigint;
  /** What the payment walk would pay now, on every loan of the borrowing. */
  paymentsNow: bigint;
  /** What the top-up walk would move now, on every loan of the borrowing. */
  topUpsNow: bigint;
  /** Every payment the plan skips now, with its reason, and the shortfall
   *  where the protocol states one (a repayment short of the reserve). A
   *  skipped payment is still owed: it is not "nothing due". */
  paymentSkips: readonly { loanId: bigint; kind: number; reason: number; missing: bigint | null }[];
  /** Every top-up the plan skips now, with its reason (the protocol states
   *  no figure for these). */
  topUpSkips: readonly { loanId: bigint; reason: number }[];
}

export function reserveFacts(p: StandingPlan): ReserveFacts {
  const sum = (xs: readonly { amount: bigint }[]) => xs.reduce((t, x) => t + x.amount, 0n);
  return {
    paymentAsset: p.paymentAsset,
    collateralAsset: p.collateralAsset,
    paymentReserve: p.paymentReserve,
    collateralReserve: p.collateralReserve,
    paymentsNow: sum(p.payments),
    topUpsNow: sum(p.topUps),
    paymentSkips: p.paymentSkips.map((s) => ({
      loanId: s.loanId,
      kind: s.instruction,
      reason: s.reason,
      missing: s.reason === SKIP_RESERVE_SHORT && s.missing > 0n ? s.missing : null,
    })),
    topUpSkips: p.topUpSkips.map((s) => ({ loanId: s.loanId, reason: s.reason })),
  };
}

/** The call each step sends. */
export function standingCall(step: StandingStep, r: StandingRead) {
  if (step === 'deduct') return { abi: PERIODIC, functionName: 'autoDeductDaily' as const, args: [r.loanId] as const };
  const id = r.plan?.borrowingId ?? 0n;
  return { abi: STANDING, functionName: step === 'payments' ? ('runPayments' as const) : ('runCollateralTopUp' as const), args: [id] as const };
}

/** What a step stands on: the read at one block and the protocol's dry run. */
export interface StandingReview {
  identity: string;
  step: StandingStep;
  read: StandingRead;
  /** null when the dry run passes, its refusal when it refuses, 'unread'
   *  when it could not be run. */
  dryRun: Refusal | null | 'unread';
  readAt: number;
}

export async function readStandingReview(own: OwnStateClient, diamond: Hex, loanId: bigint, step: StandingStep, identity: string): Promise<StandingReview> {
  const read = await own.read(async (c: PublicClient) => readStanding(c, diamond, loanId)).then((x) => x.value);
  let dryRun: StandingReview['dryRun'] = null;
  if (stillDue(step, read)) {
    const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...standingCall(step, read), account: own.account }));
    dryRun = dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null;
  }
  return { identity, step, read, dryRun, readAt: Date.now() };
}

/** What the step would do, in which token, on which loans and for whom, as a
 *  comparable string. A top-up's or payment's amount is left out: it moves
 *  with prices and time, the protocol works it out as it runs, and
 *  the borrowing's own reserve is the most it can take. */
function planKey(step: StandingStep, r: StandingRead): string {
  if (step === 'deduct') return `${r.rental?.dueAt ?? 'none'}:${r.rental?.dayFee ?? ''}:${r.rental?.asset.toLowerCase() ?? ''}`;
  const p = r.plan;
  if (p === null) return 'none';
  const asset = step === 'payments' ? p.paymentAsset : p.collateralAsset;
  const items = step === 'payments' ? p.payments.map((x) => `${x.loanId}/${x.kind}`) : p.topUps.map((t) => t.loanId.toString());
  return `${p.borrowingId}:${p.owner.toLowerCase()}:${asset.toLowerCase()}:${items.join(',')}`;
}

/** What a re-read found changed, in words, or null. */
export function standingChanged(a: StandingReview, b: StandingReview, copy: Pick<CopyAccess, 'text'>): string | null {
  if (!stillDue(b.step, b.read)) return copy.text('runYourself.noLongerDue');
  return planKey(a.step, a.read) !== planKey(b.step, b.read) ? copy.text('runYourself.planChanged') : null;
}

/** What stops the step here, in words (empty when nothing does). */
export function standingBlockers(r: StandingReview, copy: Copy): string[] {
  if (!stillDue(r.step, r.read)) return [copy.text('runYourself.noLongerDue')];
  if (r.dryRun === 'unread') return [copy.text('runYourself.dryRunUnread')];
  if (r.dryRun !== null) return [copy.format('runYourself.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

const TITLE: Readonly<Record<StandingStep, CopyKey>> = {
  payments: 'runYourself.titlePayments',
  deduct: 'runYourself.titleDeduct',
  topUp: 'runYourself.titleTopUp',
};

export function standingReceipt(r: StandingReview, amount: (asset: Hex, v: bigint) => string, copy: Copy): Receipt {
  const { text, format } = copy;
  const rows: ReceiptRow[] = [];
  const consequences: string[] = [];
  const p = r.read.plan;
  if (r.step === 'payments' && p !== null) {
    const due = paymentsDueAt(r.read);
    if (due !== null) rows.push({ label: text('runYourself.rowDue'), value: { kind: 'time', unixSeconds: Number(due) }, binding: false });
    // The walk pays every payment the plan lists, on every loan of the
    // borrowing, not only this one: each is stated.
    for (const it of p.payments)
      rows.push({
        label: format(it.kind === INSTRUCTION_REPAY_AT_DUE ? 'runYourself.rowRepayment' : 'runYourself.rowInterest', { id: it.loanId.toString() }),
        value: { kind: 'amount', asset: p.paymentAsset, amount: it.amount },
        binding: true,
      });
    consequences.push(text('runYourself.losePaymentsReserve'), text('runYourself.losePaymentsWalk'), text('runYourself.loseVpfiFee'));
    if (p.paymentSkips.length > 0) consequences.push(text('runYourself.losePaymentsSkips'));
  } else if (r.step === 'topUp' && p !== null) {
    for (const it of p.topUps)
      rows.push({
        label: format('runYourself.rowTopUp', { id: it.loanId.toString() }),
        value: { kind: 'amount', asset: p.collateralAsset, amount: it.amount },
        binding: true,
      });
    consequences.push(text('runYourself.loseTopUpReserve'), text('runYourself.loseTopUpWalk'));
  } else if (r.step === 'deduct' && r.read.rental !== null) {
    const d = r.read.rental;
    rows.push({ label: text('runYourself.rowDue'), value: { kind: 'time', unixSeconds: Number(d.dueAt) }, binding: false });
    rows.push({ label: text('runYourself.rowDayFee'), value: { kind: 'amount', asset: d.asset, amount: d.dayFee }, binding: true });
    // The last day's deduction also closes the rental: what is left is the
    // buffer, which becomes the borrower's claim.
    const last = d.daysLeft === 1n;
    rows.push({ label: text(last ? 'runYourself.rowBufferLeft' : 'runYourself.rowPrepayLeft'), value: { kind: 'text', text: amount(d.asset, d.prepay - d.dayFee) }, binding: false });
    consequences.push(text('runYourself.loseDeduct'), text('runYourself.loseVpfiFee'));
    if (last) consequences.push(text('runYourself.loseDeductFinal'));
  }
  rows.push({ label: text('runYourself.rowWho'), value: { kind: 'text', text: text('runYourself.anyone') }, binding: false });
  rows.push({ label: text('runYourself.rowBonus'), value: { kind: 'text', text: text('runYourself.bonusNone') }, binding: false });
  rows.push({ label: text('runYourself.rowGas'), value: { kind: 'text', text: text('runYourself.gasYours') }, binding: false });
  consequences.push(text('runYourself.loseRunnerFirst'), text('runYourself.loseGasLost'));
  return {
    title: format(r.step === 'deduct' && r.read.rental?.daysLeft === 1n ? 'runYourself.titleDeductFinal' : TITLE[r.step], { id: r.read.loanId.toString() }),
    rows,
    consequences,
    prompts: 1,
    readAt: r.readAt,
  };
}

type Parsed = { eventName: string; args: Record<string, unknown> };

/** RB-CONFIDENCE — what the step did, from the Diamond's own logs. Every
 *  payment, top-up and skip the walk recorded is stated, on every loan. */
export function measureStanding(r: StandingReview, logs: readonly Log[], diamond: Hex, amount: (asset: Hex, v: bigint) => string, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const p = r.read.plan;
  if (r.step === 'deduct') {
    const ev = (parseEventLogs({ abi: PERIODIC, logs: own, eventName: 'AutoDailyDeducted', strict: false }) as unknown as Parsed[]).find(
      (e) => BigInt(e.args.loanId as bigint) === r.read.loanId,
    );
    const asset = r.read.rental?.asset;
    if (!ev || !asset) return [{ status: 'not-done', label: format('runYourself.legDeduct', { id: r.read.loanId.toString(), amount: '' }), reason: text('runYourself.notRun') }];
    return [
      { status: 'done', label: format('runYourself.legDeduct', { id: r.read.loanId.toString(), amount: amount(asset, BigInt(ev.args.dayFeeDeducted as bigint)) }) },
      ...parkedLegs(own, amount, copy),
      ...vpfiFeeLegs(own, copy),
    ];
  }
  const names =
    r.step === 'payments'
      ? ['InterestPaidFromReserve', 'DueRepaymentRun', 'StandingInstructionSkipped', 'StandingInstructionAttemptFailed']
      : [...TOP_UP_RUN_EVENTS, 'StandingInstructionSkipped', 'StandingInstructionAttemptFailed'];
  const evs = parseEventLogs({ abi: STANDING, logs: own, strict: false }).filter((e) => names.includes(e.eventName)) as unknown as Parsed[];
  const legs: LegOutcome[] = [];
  for (const e of evs) {
    const id = String(e.args.loanId);
    // A top-up run, on one asset or one leg of a basket, read through the
    // one shared rule; a basket leg's asset is the event's own.
    const run = topUpRunMoved(e.eventName, e.args);
    if (run !== null) {
      const asset = (run.asset ?? p?.collateralAsset ?? null) as Hex | null;
      legs.push({
        status: 'done',
        label: asset === null ? format('runYourself.legTopUpAssetUnread', { id }) : format('runYourself.legTopUp', { id, amount: amount(asset, run.amount) }),
      });
      continue;
    }
    if (e.eventName === 'InterestPaidFromReserve' && p)
      legs.push({ status: 'done', label: format('runYourself.legInterest', { id, amount: amount(p.paymentAsset, BigInt(e.args.amount as bigint)) }) });
    else if (e.eventName === 'DueRepaymentRun' && p)
      legs.push({ status: 'done', label: format('runYourself.legRepayment', { id, amount: amount(p.paymentAsset, BigInt(e.args.amount as bigint)) }) });
    else if (e.eventName === 'StandingInstructionSkipped') {
      const missing = BigInt((e.args.missing as bigint | undefined) ?? 0n);
      const short = p && missing > 0n ? amount(p.paymentAsset, missing) : null;
      legs.push({ status: 'not-done', label: format('runYourself.legSkipped', { id }), reason: skipText(Number(e.args.reason), copy, short) });
    }
    else if (e.eventName === 'StandingInstructionAttemptFailed')
      legs.push({ status: 'not-done', label: format('runYourself.legSkipped', { id }), reason: text('runYourself.attemptFailed') });
  }
  if (legs.length === 0) return [{ status: 'not-done', label: format(TITLE[r.step], { id: r.read.loanId.toString() }), reason: text('runYourself.notRun') }];
  return [...legs, ...parkedLegs(own, amount, copy), ...vpfiFeeLegs(own, copy)];
}

/** Every leg the token refused in this transaction, stated as waiting where
 *  it is held, never as delivered: a lender-side leg (`SettlementLegParked`,
 *  `HeldLegParked`, which carry the repayment-from-reserve and interest
 *  parks) and a treasury share (`TreasuryShareParked`). */
export function parkedLegs(own: readonly Log[], amount: (asset: Hex, v: bigint) => string, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const out: LegOutcome[] = [];
  const lender = parseEventLogs({ abi: SETTLEMENT_LEG, logs: [...own], strict: false }).filter(
    (e) => e.eventName === 'SettlementLegParked' || e.eventName === 'HeldLegParked',
  ) as unknown as Parsed[];
  for (const e of lender)
    out.push({
      status: 'not-done',
      label: format('runYourself.legLenderParked', { id: String(e.args.loanId), amount: amount(e.args.asset as Hex, BigInt(e.args.amount as bigint)) }),
      reason: text('runYourself.lenderParkedWhy'),
    });
  const treasury = parseEventLogs({ abi: TREASURY_PARK, logs: [...own], eventName: 'TreasuryShareParked', strict: false }) as unknown as Parsed[];
  for (const e of treasury)
    out.push({
      status: 'not-done',
      label: format('runYourself.legTreasuryParked', { amount: amount(e.args.asset as Hex, BigInt(e.args.amount as bigint)) }),
      reason: text('runYourself.treasuryParkedWhy'),
    });
  return out;
}

/**
 * The lender's VPFI fee debit (Codex #4470 r2). Where the lender turned on the
 * VPFI fee discount, a payment to them can also take VPFI from the lender's
 * vault (`VPFIYieldFeeDiscountApplied.vpfiDeducted`). That moves the lender's
 * own VPFI, not the payer's, so each one is stated as its own leg with the
 * amount the event names. VPFI has 18 decimals on every network.
 */
export function vpfiFeeLegs(own: readonly Log[], copy: Copy): LegOutcome[] {
  const evs = parseEventLogs({ abi: VPFI_DISCOUNT, logs: [...own], eventName: 'VPFIYieldFeeDiscountApplied', strict: false }) as unknown as Parsed[];
  return evs
    .filter((e) => BigInt(e.args.vpfiDeducted as bigint) > 0n)
    .map((e) => ({
      status: 'done' as const,
      label: copy.format('runYourself.legVpfiFee', { id: String(e.args.loanId), amount: formatUnits(BigInt(e.args.vpfiDeducted as bigint), 18) }),
    }));
}
