// apps/keeper/src/automationNotice.ts
//
// #4425 — "an automatic step has not run yet": the notice a loan's
// borrower-position holder gets when an automatic step they set on the loan
// has not run as its due date nears.
//
// Automatic steps act before the due date, in a window scaled to the loan's
// term (#4424, owner decision 2026-12-13), and the keeper retries each one
// every minute until it runs or its window closes at the grace end. The
// windows are the contract's: `LoanClockFacet.getDueWindow(loanId)` returns
// when the continuation steps open, when the repayment steps open, the
// effective due date, the grace end and the term-scaled lead. Nothing here
// computes a window.
//
// Two notices, each sent once per (loan, due date, stage, holder):
//
//   - 'repaymentOpen': the repayment steps have opened (a third of the lead
//     before the due date: 24 hours on loans of 6 days or more, 4 hours on a
//     1-day loan) and a continuation the borrower set (automatic extension,
//     automatic refinance) has not run;
//   - 'due': the due date has passed, the grace period has not ended, and no
//     automatic step has run (the loan is still active and its due date has
//     not moved). A step may still run, with the late fee, until the grace
//     end, and the borrower can act by hand.
//
// A step that ran leaves nothing to tell: an extension moves the due date (a
// new due date is a new key), and a refinance or a repayment closes the loan
// (it leaves the active list). So "has not run" is read from the loan as it
// stands, not from a record of the keeper's own sends, and the notice is
// right whoever ran the step.
//
// Each step's reason is the contract's answer now, read with the same views
// the passes act on (the automatic-extension switch, the lender's consent,
// `previewExtension`, `getExtendFunding`, the payment plan's skips from
// `previewPayments`). Those passes run every minute, so this is the reason of
// their last skip, read at the moment the notice goes rather than copied from
// a log. A reason that does not read is said to be unread.
//
// No offer in the book silences a notice, and no expected step does (#2761's
// rule): every loan with an automatic plan in the window is told. The holder's
// "message me before a payment comes due" opt-out applies, as it does to the
// pre-grace warning. No amount is named.
//
// Runs inside the pre-grace watcher's run (every 15 minutes), after its pause
// check: while the protocol is paused every date is still moving, so nothing
// is sent. Armed by AUTOMATION_NOTICE_ENABLED; read-only, it sends no
// transaction. Ships disarmed.

import { decodeErrorResult, type Abi, type Address } from 'viem';
import {
  AdminFacetABI,
  AutoLifecycleFacetABI,
  AutoLifecycleSettingsFacetABI,
  BorrowingFacetABI,
  DIAMOND_ABI_VIEM,
  LoanClockFacetABI,
  LoanFacetABI,
  StandingInstructionPlanFacetABI,
} from '@vaipakam/contracts/abis';
import type {
  AutoStep,
  AutoStepReason,
  DueNoticeStage,
  PendingAutoStep,
} from '@vaipakam/lib/telegramAlerts/message';
import { batchedRead, chunkedRead, type BatchResult, type ReadClient } from './batchRead';
import { revertName } from './callErrors';
import { stillSo } from './dueNoticeState';
import { fundingVerdict } from './autoLifecycle';
import { TERMS_REFUSAL } from './termsRefusal';
import { positionHolderCalls, positionHolderFrom, positionNftForDiamond } from './positionNft';
import type { AlertDelivery, DeliveryOutcome } from './alertDelivery';
import { delivered, worthRetrying } from './alertDelivery';
import { walkFrom } from './rotate';
import type { UserThresholds } from './db';
import type { ChainConfig } from './env';

const SETTINGS_ABI = AutoLifecycleSettingsFacetABI as Abi;
const LIFECYCLE_ABI = AutoLifecycleFacetABI as Abi;
const BORROWING_ABI = BorrowingFacetABI as Abi;
const CLOCK_ABI = LoanClockFacetABI as Abi;
const LOAN_ABI = LoanFacetABI as Abi;
const PLAN_ABI = StandingInstructionPlanFacetABI as Abi;
const ADMIN_ABI = AdminFacetABI as Abi;
/** The whole Diamond's ABI, so a refusal from any facet decodes to its name. */
const REFINANCE_ABI = DIAMOND_ABI_VIEM as Abi;

/** Most notices one run sends per chain; the rest go on the next run. */
export const MAX_NOTICES_PER_RUN = 50;

/** `LoanClockFacet.getDueWindow`, unix seconds (`lead` in seconds). */
export interface DueWindow {
  continuationOpensAt: bigint;
  repaymentOpensAt: bigint;
  maturity: bigint;
  closesAt: bigint;
  lead: bigint;
}

/** The view's tuple as a {@link DueWindow}. */
export function dueWindowFrom(r: readonly bigint[]): DueWindow {
  return { continuationOpensAt: r[0], repaymentOpensAt: r[1], maturity: r[2], closesAt: r[3], lead: r[4] };
}

/** When the repayment steps open on a loan whatever lead its borrower chose:
 *  a third of the term-scaled lead before the due date (`LibDueWindow`'s cap
 *  on a borrower's own lead). The pre-grace warning and the 'repaymentOpen'
 *  notice start here. */
export function repaymentStepsOpenAt(w: DueWindow): bigint {
  const cap = w.lead / 3n;
  return w.maturity > cap ? w.maturity - cap : 0n;
}

/** Which notice a loan's window calls for at `now`; null for none. */
export function noticeStage(w: DueWindow, now: bigint): DueNoticeStage | null {
  if (now < repaymentStepsOpenAt(w)) return null;
  if (now < w.maturity) return 'repaymentOpen';
  if (now <= w.closesAt) return 'due';
  return null; // past the grace end: the default's own flow
}

/** The automatic steps a borrower set on a loan. */
export interface LoanPlan {
  extend: boolean;
  refinance: boolean;
  repay: boolean;
}

export function hasPlan(p: LoanPlan): boolean {
  return p.extend || p.refinance || p.repay;
}

/** The steps a notice is about: at the repayment opening only the
 *  continuation steps are late (the repayment has just opened); at the due
 *  date every step set has not run. */
export function stepsDue(stage: DueNoticeStage, p: LoanPlan): AutoStep[] {
  const out: AutoStep[] = [];
  if (p.extend) out.push('extend');
  if (p.refinance) out.push('refinance');
  if (stage === 'due' && p.repay) out.push('repay');
  return out;
}

/** `LibStandingInstructions.SKIP_*` as a notice reason. */
export const PAYMENT_SKIP_REASONS: ReadonlyMap<number, AutoStepReason> = new Map<number, AutoStepReason>([
  [1, 'tokenMoved'],
  [2, 'reserveEmpty'],
  [3, 'reserveShort'],
  [4, 'busy'],
  [5, 'priceUnread'],
  [6, 'paused'],
  [7, 'locked'],
  [8, 'collateralNotMoved'],
  [9, 'attemptRefused'],
  [10, 'sanctioned'],
  [11, 'notCalm'],
  [12, 'checkpointMissing'],
  [13, 'collateralShort'],
]);
/** `LibStandingInstructions.INSTRUCTION_REPAY`: the repayment at the due date. */
export const INSTRUCTION_REPAY = 3;

/** The reason the repayment from the reserve has not run on `loanId`, from
 *  the payment plan's skips; `waiting` when the plan skips nothing for it. */
export function repayReason(
  loanId: bigint,
  skips: readonly { loanId: bigint; reason: number; instruction: number }[] | null,
): AutoStepReason {
  if (skips === null) return 'unread';
  const k = skips.find((x) => BigInt(x.loanId) === loanId && Number(x.instruction) === INSTRUCTION_REPAY);
  if (!k) return 'waiting';
  return PAYMENT_SKIP_REASONS.get(Number(k.reason)) ?? 'refused';
}

/** What the extension reads said; null for a read that failed. */
export interface ExtendReads {
  switchOn: boolean | null;
  lenderOn: boolean | null;
  /** The preview's refusal decoded to its error name; '' for none; null for
   *  a read that failed or a refusal that did not decode. */
  refusal: string | null;
  unfunded: boolean | null;
}

/** The reason the automatic extension has not run, in the order the
 *  extension is judged: the network's switch, the lender's consent, the
 *  contract's own refusal, then the funding. */
export function extendReason(r: ExtendReads): AutoStepReason {
  if (r.switchOn === null) return 'unread';
  if (!r.switchOn) return 'switchOff';
  if (r.lenderOn === null) return 'unread';
  if (!r.lenderOn) return 'lenderOff';
  if (r.refusal === null) return 'unread';
  if (r.refusal === TERMS_REFUSAL) return 'terms';
  if (r.refusal !== '') return 'refused';
  if (r.unfunded === null) return 'unread';
  return r.unfunded ? 'unfunded' : 'waiting';
}

/** A preview's refusal bytes as the error's name: '' for none, null when the
 *  bytes do not decode against the Diamond's errors. */
export function refusalName(data: `0x${string}`): string | null {
  if (data === '0x') return '';
  try {
    return decodeErrorResult({ abi: DIAMOND_ABI_VIEM as Abi, data }).errorName;
  } catch {
    return null;
  }
}

/** Why a standing refinance request has not been filled, from the acceptance
 *  check: unfilled when it could be accepted, blocked when the contract names
 *  a reason it could not. A failure that names none is a value not read. */
export function requestReason(check: BatchResult | undefined): AutoStepReason {
  if (check?.status === 'success') return 'noMatch';
  const name = revertName(check?.error);
  return name === undefined || name === 'FunctionDoesNotExist' ? 'unread' : 'requestBlocked';
}

/** One notice's key. */
export interface DueNoticeKey {
  chainId: number;
  diamond: Address;
  loanId: bigint;
  dueAt: number;
  stage: DueNoticeStage;
  holder: Address;
}

/** Which notices went (`keeper_due_notice`). */
export interface DueNoticeStore {
  sent(k: DueNoticeKey): Promise<boolean>;
  markSent(k: DueNoticeKey, nowSec: number): Promise<void>;
}

/** The notice record in the keeper's private database. */
export function d1DueNoticeStore(db: D1Database): DueNoticeStore {
  return {
    async sent(k) {
      const row = await db
        .prepare(
          `SELECT 1 AS hit FROM keeper_due_notice
             WHERE chain_id = ?1 AND diamond = ?2 AND loan_id = ?3 AND due_at = ?4 AND stage = ?5 AND holder = ?6`,
        )
        .bind(k.chainId, k.diamond.toLowerCase(), Number(k.loanId), k.dueAt, k.stage, k.holder.toLowerCase())
        .first<{ hit: number }>();
      return row !== null;
    },
    async markSent(k, nowSec) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO keeper_due_notice (chain_id, diamond, loan_id, due_at, stage, holder, sent_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
        )
        .bind(k.chainId, k.diamond.toLowerCase(), Number(k.loanId), k.dueAt, k.stage, k.holder.toLowerCase(), nowSec)
        .run();
    },
  };
}

/** One notice as it goes out. */
export interface DueNotice {
  holder: Address;
  loanId: bigint;
  stage: DueNoticeStage;
  dueAt: number;
  graceEndAt: number;
  steps: PendingAutoStep[];
}

export type NotifyDue = (n: DueNotice) => Promise<DeliveryOutcome>;

/** What one chain's run did, for its log line and the tests. */
export interface DueNoticeReport {
  chainId: number;
  planned: number;
  staged: number;
  /** Notices a channel took, and so recorded. */
  sent: number;
  already: number;
  optedOut: number;
  /** Notices no channel took this run; not recorded, tried again next run. */
  retry: number;
  /** The same, where no channel can take one as things stand (no chat linked
   *  or Push subscription, or a channel off): it goes once one can. */
  unreachable: number;
  /** Notices whose loan changed, or could not be read again, between being
   *  assembled and being sent: neither sent nor recorded. */
  changed: number;
  unread: string[];
  capped: number;
}

export function describeDueNoticeReport(r: DueNoticeReport): string {
  const parts = [
    `planned=${r.planned}`,
    `in-window=${r.staged}`,
    `sent=${r.sent}`,
    `already-sent=${r.already}`,
    `opted-out=${r.optedOut}`,
    `retry=${r.retry}`,
    `no-channel=${r.unreachable}`,
    `changed=${r.changed}`,
  ];
  if (r.capped > 0) parts.push(`left-for-next-run=${r.capped}`);
  if (r.unread.length > 0) parts.push(`unread: ${r.unread.slice(0, 5).join('; ')}${r.unread.length > 5 ? ` (+${r.unread.length - 5})` : ''}`);
  return `[keeper] preGraceWatcher automation notices chain=${r.chainId} ${parts.join(' ')}`;
}

/** What a run needs; the chain reads go through `client`. */
export interface DueNoticeDeps {
  client: ReadClient;
  /** The block the watcher read its loan list and refinance caps at. Every
   *  read a notice is assembled from is made there, so a notice never joins
   *  one holder's plan to another's address. */
  blockNumber: bigint;
  /** The active loans the watcher listed. */
  loanIds: readonly bigint[];
  /** The loans whose auto-refinance caps the watcher read as enabled. */
  refinanceOn: ReadonlySet<bigint>;
  /** The loans whose auto-refinance caps the watcher could not read: their
   *  plan is unknown, so they are not told this run (Codex #4449). */
  refinanceUnread: ReadonlySet<bigint>;
  /** The address the keeper's extension pass signs from. The extension is
   *  previewed as that caller, so an automated run's refusals (a held
   *  account among them) are the ones told (Codex #4449). */
  extendCaller: Address;
  /** Whether the keeper's own pass for each step would run now (the keeper
   *  enabled and the step's arming flag on). A step whose pass is off is
   *  told as `notRunning`, never as something tried again (Codex #4449 r1).
   *  Refinance has no such pass here: any matcher completes it. */
  running: { extend: boolean; repay: boolean };
  subsByWallet: ReadonlyMap<string, UserThresholds>;
  store: DueNoticeStore;
  notify: NotifyDue;
  nowSec: number;
}

const ok = (r: BatchResult | undefined): r is BatchResult & { status: 'success' } => r?.status === 'success';

/**
 * One chain's notices. Reads in stages, each on the survivors of the last:
 * the plan of every active loan, the due window of each planned loan, then,
 * for loans in a notice window, the holder and the reasons.
 */
export async function automationNoticesOnce(chainId: number, diamond: Address, d: DueNoticeDeps): Promise<DueNoticeReport> {
  const report: DueNoticeReport = { chainId, planned: 0, staged: 0, sent: 0, already: 0, optedOut: 0, retry: 0, unreachable: 0, changed: 0, unread: [], capped: 0 };
  const label = `${chainId} automation notices`;
  if (d.loanIds.length === 0) return report;

  // 1. The plan: extension caps and the borrowing each loan counts in.
  const firstReads = await chunkedRead(
    d.client,
    d.loanIds.flatMap((loanId) => [
      { address: diamond, abi: SETTINGS_ABI, functionName: 'getAutoExtendBorrowerCaps', args: [loanId] },
      { address: diamond, abi: BORROWING_ABI, functionName: 'borrowingOf', args: [loanId] },
    ]),
    (c) => c,
    `${label} plan`,
    d.blockNumber,
  );
  const extendOn = new Map<bigint, boolean>();
  const borrowingOf = new Map<bigint, bigint>();
  // A loan any part of whose plan went unread is not told this run: a notice
  // that left out an unread step would be stamped and the step never
  // reported once the read recovers (Codex #4449). It is listed as unread
  // and read again on the next run, with nothing stamped.
  const planUnknown = new Set<bigint>(d.refinanceUnread);
  d.loanIds.forEach((loanId, i) => {
    const caps = firstReads[2 * i];
    const b = firstReads[2 * i + 1];
    if (ok(caps)) extendOn.set(loanId, (caps.result as { enabled: boolean }).enabled);
    else {
      report.unread.push(`loan ${loanId} extension caps`);
      planUnknown.add(loanId);
    }
    if (ok(b)) borrowingOf.set(loanId, BigInt(b.result as bigint));
    else {
      report.unread.push(`loan ${loanId} borrowing`);
      planUnknown.add(loanId);
    }
  });
  const borrowings = [...new Set([...borrowingOf.values()].filter((b) => b !== 0n))];
  const borrowingReads = await chunkedRead(
    d.client,
    borrowings,
    (b) => ({ address: diamond, abi: BORROWING_ABI, functionName: 'getBorrowing', args: [b] }),
    `${label} borrowing`,
    d.blockNumber,
  );
  const repayAtDue = new Map<bigint, boolean>();
  borrowings.forEach((b, i) => {
    const r = borrowingReads[i];
    if (ok(r)) repayAtDue.set(b, Boolean((r.result as { instructions: { repayAtDue: boolean } }).instructions.repayAtDue));
    else report.unread.push(`borrowing ${b}`);
  });
  const plans = new Map<bigint, LoanPlan>();
  for (const loanId of d.loanIds) {
    if (planUnknown.has(loanId)) continue;
    const b = borrowingOf.get(loanId) ?? 0n;
    if (b !== 0n && !repayAtDue.has(b)) continue; // its instructions went unread
    const p: LoanPlan = {
      extend: extendOn.get(loanId) === true,
      refinance: d.refinanceOn.has(loanId),
      repay: b !== 0n && repayAtDue.get(b) === true,
    };
    if (hasPlan(p)) plans.set(loanId, p);
  }
  report.planned = plans.size;
  if (plans.size === 0) return report;

  // 2. The due window of each planned loan, and its stage now.
  const planned = [...plans.keys()];
  const windowReads = await chunkedRead(
    d.client,
    planned,
    (loanId) => ({ address: diamond, abi: CLOCK_ABI, functionName: 'getDueWindow', args: [loanId] }),
    `${label} due window`,
    d.blockNumber,
  );
  const now = BigInt(d.nowSec);
  const staged: { loanId: bigint; stage: DueNoticeStage; w: DueWindow; steps: AutoStep[] }[] = [];
  planned.forEach((loanId, i) => {
    const r = windowReads[i];
    if (!ok(r)) {
      report.unread.push(`loan ${loanId} due window`);
      return;
    }
    const w = dueWindowFrom(r.result as readonly bigint[]);
    const stage = noticeStage(w, now);
    if (stage === null) return;
    const steps = stepsDue(stage, plans.get(loanId)!);
    if (steps.length > 0) staged.push({ loanId, stage, w, steps });
  });
  report.staged = staged.length;
  if (staged.length === 0) return report;

  // 3. The live borrower-position holder of each loan in a window.
  const detailReads = await chunkedRead(
    d.client,
    staged,
    (s) => ({ address: diamond, abi: LOAN_ABI, functionName: 'getLoanDetails', args: [s.loanId] }),
    `${label} details`,
    d.blockNumber,
  );
  const surface = positionNftForDiamond(diamond);
  const holderCalls: { i: number; tokenId: bigint; calls: ReturnType<typeof positionHolderCalls> }[] = [];
  staged.forEach((s, i) => {
    const r = detailReads[i];
    if (!ok(r)) {
      report.unread.push(`loan ${s.loanId} details`);
      return;
    }
    const loan = r.result as { status: number; borrowerTokenId: bigint };
    if (Number(loan.status) !== 0 /* Active */) return;
    holderCalls.push({ i, tokenId: loan.borrowerTokenId, calls: positionHolderCalls(surface, loan.borrowerTokenId) });
  });
  const holderReads = await chunkedRead(
    d.client,
    holderCalls.flatMap((h) => [h.calls.owner, h.calls.retired]),
    (c) => c,
    `${label} holder`,
    d.blockNumber,
  );
  const candidates: { s: (typeof staged)[number]; holder: Address; tokenId: bigint }[] = [];
  holderCalls.forEach((h, j) => {
    const owner = holderReads[2 * j];
    const retired = holderReads[2 * j + 1];
    const s = staged[h.i];
    if (!ok(owner) || !ok(retired)) {
      report.unread.push(`loan ${s.loanId} holder`);
      return;
    }
    const holder = positionHolderFrom(owner.result as Address, retired.result as boolean);
    if (holder === 'gone') return;
    candidates.push({ s, holder: holder as Address, tokenId: h.tokenId });
  });

  // 4. Drop what went already or what the holder opted out of, then cap.
  // The walk starts at a point that moves each run and spreads over the whole
  // list, so notices that keep failing to send, or that nobody can receive,
  // cannot hold the rest past the cap (Codex #4449).
  const rotated = walkFrom(candidates, Math.floor(d.nowSec / 60));
  const todo: { s: (typeof staged)[number]; holder: Address; tokenId: bigint; key: DueNoticeKey }[] = [];
  for (const c of rotated) {
    const sub = d.subsByWallet.get(c.holder.toLowerCase());
    if (sub && sub.notify_maturity_approaching === 0) {
      report.optedOut += 1;
      continue;
    }
    const key: DueNoticeKey = { chainId, diamond, loanId: c.s.loanId, dueAt: Number(c.s.w.maturity), stage: c.s.stage, holder: c.holder };
    // eslint-disable-next-line no-await-in-loop
    if (await d.store.sent(key)) {
      report.already += 1;
      continue;
    }
    if (todo.length >= MAX_NOTICES_PER_RUN) {
      report.capped += 1;
      continue;
    }
    todo.push({ ...c, key });
  }
  if (todo.length === 0) return report;

  // 5. Each step's reason, as the contract stated it at the same block.
  const reasons = await readReasons(d.client, diamond, todo.map((t) => ({ loanId: t.s.loanId, holder: t.holder, steps: t.s.steps, borrowingId: borrowingOf.get(t.s.loanId) ?? 0n })), d.running, d.extendCaller, d.blockNumber, label);

  // 6. Send what still holds; a notice is recorded only once a channel took it.
  for (const t of todo) {
    const plan = plans.get(t.s.loanId)!;
    const borrowingId = borrowingOf.get(t.s.loanId) ?? 0n;
    // eslint-disable-next-line no-await-in-loop
    const holds = await stillSo(
      d.client,
      diamond,
      [
        {
          loanId: t.s.loanId,
          maturity: t.s.w.maturity,
          recipient: { borrowerTokenId: t.tokenId, holder: t.holder },
          refinance: plan.refinance,
          extend: plan.extend,
          borrowingId,
        },
      ],
      borrowingId === 0n ? [] : [{ borrowingId, repayAtDue: plan.repay }],
      `${label} loan ${t.s.loanId}`,
    );
    if (!holds) {
      report.changed += 1;
      continue;
    }
    const notice: DueNotice = {
      holder: t.holder,
      loanId: t.s.loanId,
      stage: t.s.stage,
      dueAt: Number(t.s.w.maturity),
      graceEndAt: Number(t.s.w.closesAt),
      steps: t.s.steps.map((step) => ({ step, reason: reasons.get(t.s.loanId)?.get(step) ?? 'unread' })),
    };
    // eslint-disable-next-line no-await-in-loop
    const outcome = await d.notify(notice);
    if (!delivered(outcome)) {
      if (worthRetrying(outcome)) report.retry += 1;
      else report.unreachable += 1;
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    await d.store.markSent(t.key, d.nowSec);
    report.sent += 1;
  }
  return report;
}

/** The reasons of every pending step of the loans to tell, keyed by loan. */
async function readReasons(
  client: ReadClient,
  diamond: Address,
  loans: readonly { loanId: bigint; holder: Address; steps: readonly AutoStep[]; borrowingId: bigint }[],
  running: DueNoticeDeps['running'],
  extendCaller: Address,
  blockNumber: bigint,
  label: string,
): Promise<Map<bigint, Map<AutoStep, AutoStepReason>>> {
  const out = new Map<bigint, Map<AutoStep, AutoStepReason>>();
  for (const l of loans) out.set(l.loanId, new Map());

  // A step whose keeper pass is off on this network is not being tried, so
  // that is what the holder is told, whatever the contract would say (the
  // contract's reasons are read only for steps that are being tried).
  for (const l of loans) {
    if (!running.extend && l.steps.includes('extend')) out.get(l.loanId)!.set('extend', 'notRunning');
    if (!running.repay && l.steps.includes('repay')) out.get(l.loanId)!.set('repay', 'notRunning');
  }

  // Refinance: it completes inside the accept or match that fills the
  // borrower's request. The limits alone post none, so the loan's recorded
  // request is read, then, for one that stands, whether it could be accepted.
  const ref = loans.filter((l) => l.steps.includes('refinance'));
  const requests = await chunkedRead(
    client,
    ref,
    (l) => ({ address: diamond, abi: REFINANCE_ABI, functionName: 'getRefinanceRequest', args: [l.loanId] }),
    `${label} refinance request`,
    blockNumber,
  );
  const standing: { loanId: bigint; offerId: bigint }[] = [];
  ref.forEach((l, i) => {
    const r = requests[i];
    if (!ok(r)) {
      out.get(l.loanId)!.set('refinance', 'unread');
      return;
    }
    const [offerId, live] = r.result as readonly [bigint, boolean];
    if (offerId === 0n) out.get(l.loanId)!.set('refinance', 'noRequest');
    else if (!live) out.get(l.loanId)!.set('refinance', 'requestEnded');
    else standing.push({ loanId: l.loanId, offerId });
  });
  const checks = await chunkedRead(
    client,
    standing,
    (x) => ({ address: diamond, abi: REFINANCE_ABI, functionName: 'checkRefinanceRequest', args: [x.loanId, x.offerId] }),
    `${label} refinance check`,
    blockNumber,
  );
  standing.forEach((x, i) => out.get(x.loanId)!.set('refinance', requestReason(checks[i])));

  // Extension: the switch once, then per loan the lender's consent, the
  // preview's refusal and the funding of the holder's vault.
  const ext = running.extend ? loans.filter((l) => l.steps.includes('extend')) : [];
  if (ext.length > 0) {
    const [sw] = await batchedRead(client, [{ address: diamond, abi: ADMIN_ABI, functionName: 'getAutoExtendEnabled', args: [] }], `${label} switch`, blockNumber);
    const switchOn = ok(sw) ? Boolean(sw.result) : null;
    const reads = await chunkedRead(
      client,
      ext.flatMap((l) => [
        { address: diamond, abi: SETTINGS_ABI, functionName: 'getAutoExtendLenderCaps', args: [l.loanId] },
        { address: diamond, abi: LIFECYCLE_ABI, functionName: 'previewExtension', args: [l.loanId, extendCaller] },
        { address: diamond, abi: SETTINGS_ABI, functionName: 'getExtendFunding', args: [l.loanId, l.holder] },
      ]),
      (c) => c,
      `${label} extension`,
      blockNumber,
    );
    ext.forEach((l, i) => {
      const lender = reads[3 * i];
      const preview = reads[3 * i + 1];
      const funding = reads[3 * i + 2];
      const f = ok(funding) ? (funding.result as readonly [Address, bigint, bigint, bigint, bigint]) : null;
      out.get(l.loanId)!.set(
        'extend',
        extendReason({
          switchOn,
          lenderOn: ok(lender) ? (lender.result as { enabled: boolean }).enabled : null,
          refusal: ok(preview) ? refusalName((preview.result as readonly [number, bigint, `0x${string}`])[2]) : null,
          unfunded: f === null ? null : fundingVerdict({ asset: f[0], reserved: f[1], otherFree: f[2], chargeNow: f[3] }) !== null,
        }),
      );
    });
  }

  // Repayment from the reserve: the payment plan's skips, once per borrowing.
  const rep = running.repay ? loans.filter((l) => l.steps.includes('repay') && l.borrowingId !== 0n) : [];
  const bIds = [...new Set(rep.map((l) => l.borrowingId))];
  if (bIds.length > 0) {
    const reads = await chunkedRead(
      client,
      bIds,
      (b) => ({ address: diamond, abi: PLAN_ABI, functionName: 'previewPayments', args: [b] }),
      `${label} payments`,
      blockNumber,
    );
    const skipsOf = new Map<bigint, readonly { loanId: bigint; reason: number; instruction: number }[] | null>();
    bIds.forEach((b, i) => {
      const r = reads[i];
      skipsOf.set(b, ok(r) ? ((r.result as readonly [unknown, readonly { loanId: bigint; reason: number; instruction: number }[]])[1]) : null);
    });
    for (const l of rep) out.get(l.loanId)!.set('repay', repayReason(l.loanId, skipsOf.get(l.borrowingId) ?? null));
  }
  return out;
}

/** The notice through the agent (Telegram) and the Push channel, as the
 *  pre-grace warning goes. Telegram goes whether or not the holder has a
 *  subscription row: the agent answers `off` when they linked no chat. */
export function notifyDue(alerts: AlertDelivery, chain: ChainConfig, subsByWallet: ReadonlyMap<string, UserThresholds>): NotifyDue {
  return (n) => {
    const sub = subsByWallet.get(n.holder.toLowerCase());
    const alert = {
      kind: 'automationNotRun' as const,
      loanId: Number(n.loanId),
      stage: n.stage,
      dueAt: n.dueAt,
      graceEndAt: n.graceEndAt,
      steps: n.steps,
    };
    return alerts.deliver({
      diamond: chain.diamond as string,
      message: { chainId: chain.id, wallet: n.holder.toLowerCase(), alert },
      push: sub?.push_channel ? { subscriber: sub.wallet, locale: sub.locale ?? null, chainName: chain.name } : null,
    });
  };
}
