import { runGrants } from "./vaultGrants";
// apps/keeper/src/standingInstructions.ts
//
// #3681 / Borrowing A — the STANDING INSTRUCTIONS pass: runs the walks a
// borrower's standing instructions set over a BORROWING (BorrowingDesign §5,
// §14), each paid from the owner's own reserve for that borrowing
// (`StandingInstructionFacet`). Both executors are open to any caller, and the
// caller chooses nothing and receives nothing: the borrowing's settings, its
// loans and the reserve fix every amount and the order. Without a keeper a
// walk waits for someone to submit it by hand.
//
// Two steps, each with its own arming flag:
//
//   1. COLLATERAL TOP-UP — `runCollateralTopUp(borrowingId)`. The contract
//      walks the borrowing's loans lowest health factor first (ties to the
//      lower loan id) and moves, from the collateral reserve, the least that
//      brings each loan under the owner's trigger back to the target, or what
//      is left of the reserve. A loan tops up at most once per governed
//      interval. No tokens leave the owner's vault. STANDING_TOPUP_ENABLED.
//   2. PAYMENTS — `runPayments(borrowingId)`: ONE walk over the borrowing's
//      ended-period interest and, inside the owner's lead window, whole
//      repayments, in the order each fell due (ties to the lower loan id,
//      interest before repayment). The design made the old interest and
//      repayment steps one step with one flag. STANDING_PAYMENTS_ENABLED.
//
// Per chain, per run (every minute), for the borrowings the indexer's ledger
// of `StandingInstructionsSet` names, a page a run above a floor that moves
// only on what the finalized block shows (`ledgerRotation.ts`). Each borrowing
// is judged from ONE read, `getBorrowingReserve(borrowingId, 0)`: the
// contract's own plan host (`StandingInstructionPlanFacet`) returns what each
// walk would move now and every loan it would skip and why, the same plan the
// executors carry out. The pass sends a walk only when that plan has
// something to move: a walk that would only record skips (an empty or short
// reserve, a locked account, a moved token, a missing price) costs gas and
// changes nothing, so it is held and named on the run's line instead.
//
// A skip the plan cannot see (a moved position not yet consolidated, a
// payment whose delivery a token refused) still lands: the contract records
// it with `StandingInstructionSkipped` or `StandingInstructionAttemptFailed`.
// A walk that lands having moved nothing holds that borrowing's step for
// SKIP_HOLD_SEC, so such a skip costs gas at most once per hold. A paused
// protocol is read once per run, before any send.
//
// Every call is simulated on the current state first and sent only when the
// simulation succeeds; each waits for its receipt before the next
// (`stepSender.ts`). Each step has its own share of the run's sends.
//
// Publish availability separately for each walk. Either can be switched off.
//
// The prune (`BorrowingFacet.prune`) is NOT run here: every open, add and
// gather prunes first, and every walk skips a loan that no longer counts, so
// an unpruned list holds no one back (its ledger row says so).
//
// Gated by KEEPER_ENABLED, then each step by its own flag. The pass does
// publishes only status while no step is armed. Ships disarmed.

import { createPublicClient, decodeEventLog, http, zeroAddress, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { AdminFacetABI, DIAMOND_ABI_VIEM, StandingInstructionFacetABI, StandingInstructionPlanFacetABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { reportScan } from './stepStatus';
import { buildKeeperContext, passIsArmed, subStepArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline } from './batchRead';
import { shortErr } from './callErrors';
import { d1EventLedger, type EventLedger } from './eventLedger';
import { attemptOrder, readLedgerRotation } from './ledgerRotation';
import { PassReader } from './passReader';
import { runIndex } from './runWindow';
import { d1ScanCursors, type ScanCursors } from './scanCursors';
import { StepSender } from './stepSender';

const pick = (abi: unknown, names: readonly string[]): Abi =>
  (abi as Abi).filter((x) => (x.type === 'function' || x.type === 'event') && names.includes(x.name)) as Abi;

export const ABI = [
  ...pick(StandingInstructionFacetABI, [
    'runCollateralTopUp',
    'runPayments',
    'CollateralTopUpRun',
    'InterestPaidFromReserve',
    'DueRepaymentRun',
    'StandingInstructionSkipped',
    'StandingInstructionAttemptFailed',
  ]),
  ...pick(StandingInstructionPlanFacetABI, ['getBorrowingReserve']),
  ...pick(AdminFacetABI, ['paused']),
  // The facet's own errors, then every other error the Diamond can revert
  // with, so a refusal from deep in a walk is named, not hex.
  ...(StandingInstructionFacetABI as Abi).filter((x) => x.type === 'error'),
  ...DIAMOND_ABI_VIEM.filter(
    (x) => x.type === 'error' && !(StandingInstructionFacetABI as Abi).some((y) => y.type === 'error' && y.name === x.name),
  ),
] as Abi;

/** The pass's cadence, in seconds; the scheduler reads it from here. A
 *  top-up is a response to a falling health factor, so it runs every minute. */
export const PASS_CADENCE_SEC = 60;
/** The two steps, by their send-budget names. */
export const STEPS = ['topUp', 'payments'] as const;
export type Step = (typeof STEPS)[number];
/** Each step's share of a run's sends, per chain. */
export const STEP_SENDS: Readonly<Record<Step, number>> = { topUp: 5, payments: 5 };
export const MAX_SENDS_PER_RUN = Object.values(STEP_SENDS).reduce((a, b) => a + b, 0);
export const RECEIPT_TIMEOUT_MS = 30_000;
/** Ledger rows read per run, rotating above the floor. One read a borrowing,
 *  each carrying a plan of at most the list cap's loans. */
export const PAGE = 100;
export const FLOOR_ITEM = 'set-floor';
export const NEXT_ITEM = 'set-next';
/** The cursor item holding the walks held after one landed moving nothing. */
export const HOLDS_ITEM = 'skip-holds';
/** How long a walk that landed moving nothing waits before it is tried again:
 *  the skips it recorded changed nothing, and the reasons the plan cannot see
 *  (a moved position not yet consolidated, a refused delivery) last minutes
 *  to days. */
export const SKIP_HOLD_SEC = 30 * 60;
export const SET_EVENT = 'StandingInstructionsSet';

/** `LibStandingInstructions.INSTRUCTION_*`, in words. */
export const INSTRUCTION_NAMES: ReadonlyMap<number, string> = new Map([
  [1, 'top-up'],
  [2, 'interest'],
  [3, 'repayment'],
]);
/** `LibStandingInstructions.SKIP_*`, in words. */
export const SKIP_REASONS: ReadonlyMap<number, string> = new Map([
  [1, "the loan's borrower token moved"],
  [2, 'the reserve is empty'],
  [3, 'the reserve is short of the whole repayment'],
  [4, 'a sale, offset, refinance or intent is live on the loan'],
  [5, 'the price or health factor could not be read'],
  [6, 'the platform is paused'],
  [7, "the owner's account is locked or was replaced"],
  [8, "the collateral has not yet moved to the holder's vault"],
  [9, 'the attempt was refused, so nothing moved'],
  [10, "the reserve's owner is sanctions-flagged, so the top-up may not add collateral"],
  [11, 'the market is not calm'],
  [12, 'a checkpoint the calm test needs is missing'],
  [13, 'even the whole collateral cannot cover it'],
  [14, 'the top-up acts first'],
]);

export const PAUSED_REFUSAL = 'EnforcedPause';
/** The contract's refusals that describe the borrowing at the current block
 *  (the plan said otherwise a moment before, or another caller ran the walk
 *  first): named on the run's line, and tried again on a later run. */
export const REFUSALS: ReadonlyMap<string, string> = new Map([
  ['NothingToRun', 'nothing to run at the current block'],
  ['StandingInstructionNotSet', 'the instruction was cleared'],
  ['BorrowingUnknown', 'the borrowing does not exist'],
]);

/** What one chain's run reads and signs with. Injected so a run is testable. */
export interface StandingInstructionsDeps {
  /** Deadline-bound client: single reads and simulations. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the deadline themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  cursors: ScanCursors;
  ledger: EventLedger;
  /** Which run this is (`runIndex`): where the page's attempts start. */
  visit: number;
  /** The steps armed on this keeper. */
  armed: ReadonlySet<Step>;
}

/** `StandingInstructionPlanFacet.WalkSkip`. */
export interface WalkSkip {
  loanId: bigint;
  reason: number;
  missing: bigint;
  instruction: number;
}

/** `StandingInstructionPlanFacet.ReserveView`, the fields the pass reads. */
export interface BorrowingPlan {
  owner: Address;
  instructions: { topUpTriggerHf: bigint; payInterest: boolean; repayAtDue: boolean };
  topUpsNow: readonly { loanId: bigint; healthFactor: bigint; amount: bigint }[];
  topUpSkipsNow: readonly WalkSkip[];
  paymentsNow: readonly { loanId: bigint; kind: number; fellDueAt: bigint; amount: bigint }[];
  paymentSkipsNow: readonly WalkSkip[];
}

/** What the pass makes of one borrowing (`borrowingVerdict`). */
export interface BorrowingVerdict {
  send: Step[];
  held: { step: Step; why: string }[];
}

/** One skip, in words. */
export function describeSkip(k: WalkSkip): string {
  const what = INSTRUCTION_NAMES.get(Number(k.instruction)) ?? `instruction ${k.instruction}`;
  const why = SKIP_REASONS.get(Number(k.reason)) ?? `skip reason ${k.reason}`;
  const missing = BigInt(k.missing);
  return `loan ${k.loanId} ${what}: ${why}${missing > 0n ? ` (${missing} missing)` : ''}`;
}

/**
 * What the pass makes of a borrowing, from the contract's own plan. Pure;
 * exported for tests. A walk is sent only when its plan moves something; the
 * loans it would skip are named, and a walk that would only skip is held.
 */
export function borrowingVerdict(v: BorrowingPlan): BorrowingVerdict {
  const out: BorrowingVerdict = { send: [], held: [] };
  if (v.owner === zeroAddress) return out;
  const i = v.instructions;
  // A locked or replaced account is in each loan's skip, so it is named there.
  if (BigInt(i.topUpTriggerHf) !== 0n) {
    if (v.topUpsNow.length > 0) out.send.push('topUp');
    for (const k of v.topUpSkipsNow) out.held.push({ step: 'topUp', why: describeSkip(k) });
  }
  if (i.payInterest || i.repayAtDue) {
    if (v.paymentsNow.length > 0) out.send.push('payments');
    for (const k of v.paymentSkipsNow) out.held.push({ step: 'payments', why: describeSkip(k) });
  }
  return out;
}

/** Whether a borrowing's row can leave the rotation: the borrowing is unknown
 *  or carries no instruction. A cleared and re-set instruction is a fresh row. */
export function borrowingFinished(v: BorrowingPlan): boolean {
  const i = v.instructions;
  return v.owner === zeroAddress || (BigInt(i.topUpTriggerHf) === 0n && !i.payInterest && !i.repayAtDue);
}

/** One walk that landed. */
export interface Run {
  step: Step;
  borrowingId: bigint;
  /** What moved, loan by loan (`loanId:amount`, a repayment marked). */
  moved: string[];
  /** The loans the walk skipped or whose attempt failed, in words. */
  skipped: string[];
}

/** What a run did on one chain: its log line's figures, and what tests read. */
export interface StandingInstructionsReport {
  chainId: number;
  paused?: boolean;
  skipped?: string;
  /** Borrowings the ledger page named. */
  named: number;
  /** Walks due on their borrowing's own plan. */
  due: number;
  ran: Run[];
  /** Walks or loans held on the plan, or held after a walk that moved nothing. */
  held: string[];
  /** Calls the contract declined for a reason of the borrowing's own. */
  declined: string[];
  /** Due walks left for a later run by a step's share of sends. */
  deferred: number;
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
}

export async function runStandingInstructions(env: Env, tick: PassTick): Promise<void> {
  const enabled = passIsArmed(env, 'standingInstructions');
  const refills = enabled && subStepArmed(env, "standingInstructions", "reserve refills", "RESERVE_REFILL_ENABLED");
  const claims = enabled && subStepArmed(env, "standingInstructions", "vault claims", "AUTO_CLAIM_ENABLED");
  const armed = new Set<Step>();
  if (enabled && subStepArmed(env, 'standingInstructions', 'collateral top-up', 'STANDING_TOPUP_ENABLED')) armed.add('topUp');
  if (enabled && subStepArmed(env, 'standingInstructions', 'payments', 'STANDING_PAYMENTS_ENABLED')) armed.add('payments');
  if (!claims && !refills && armed.size === 0) {
    console.log('[keeper] standingInstructions: no instruction step is armed, so nothing runs');
  }
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  const sendDeadline = tick.deadlineMs;
  const visit = runIndex(tick, PASS_CADENCE_SEC * 1000);
  const ledger = d1EventLedger(env.DB);
  // Chains side by side (runWindow.ts, rule 1): each has its own nonce lane.
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      const observedAt = Math.floor(Date.now() / 1000);
      let scanned = false;
      try {
        if (!claims && !refills && !armed.size) return;
        const plain = createPublicClient({ transport: http(chain.rpc) }) as PublicClient;
        const client = deadlineClient(plain, sendDeadline);
        const deps: StandingInstructionsDeps = {
          client,
          readClient: plain,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          cursors: d1ScanCursors(env.KEEPER_DB, chain.id, chain.diamond as string, 'standingInstructions'),
          ledger,
          visit,
          armed,
        };
        if (armed.size) {
          const report = await standingInstructionsOnce(chain.id, chain.diamond as Address, deps);
          scanned = !report.skipped && !report.paused && !report.stopped && !report.unread.size;
          console.log(describeReport(report));
        }
        if (refills) await runGrants(chain.id, chain.diamond as Address, deps, true);
        if (claims) await runGrants(chain.id, chain.diamond as Address, deps);
      } catch (err) {
        console.error(`[keeper] standingInstructions chain=${chain.id} failed: ${shortErr(err)}`);
      } finally {
        await Promise.all(STEPS.map((step) =>
          reportScan(env.DB, chain.id, chain.diamond!, step, observedAt, scanned && armed.has(step)),
        ));
      }
    }),
  );
}

/** The run's one line for a chain. */
export function describeReport(r: StandingInstructionsReport): string {
  if (r.skipped) return `[keeper] standingInstructions chain=${r.chainId}: not worked this run: ${r.skipped}`;
  const ran = r.ran
    .map((x) => `${x.step}:${x.borrowingId}(${x.moved.join(',') || 'nothing moved'}${x.skipped.length > 0 ? `; skipped ${x.skipped.join('; ')}` : ''})`)
    .join(' ');
  const parts = [
    `[keeper] standingInstructions chain=${r.chainId}`,
    `named=${r.named}`,
    `due=${r.due}`,
    `ran=${ran || 'none'}`,
    ...(r.held.length > 0 ? [`held=${r.held.join('; ')}`] : []),
    ...(r.declined.length > 0 ? [`declined=${r.declined.join('; ')}`] : []),
    ...(r.deferred > 0 ? [`deferred=${r.deferred} (taken on later runs)`] : []),
    ...(r.refused.size > 0 ? [`refused=${[...r.refused].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.unread.size > 0 ? [`unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ];
  return parts.join(' ');
}

const FUNCTION_OF: Readonly<Record<Step, string>> = { topUp: 'runCollateralTopUp', payments: 'runPayments' };

type Log = { address: Address; data: Hex; topics: readonly Hex[] };

function eventsOf(diamond: Address, logs: readonly Log[]): { name: string; args: Record<string, unknown> }[] {
  const out: { name: string; args: Record<string, unknown> }[] = [];
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      out.push({ name: String(ev.eventName), args: ev.args as unknown as Record<string, unknown> });
    } catch {
      // Another event of the transaction.
    }
  }
  return out;
}

/**
 * What a landed walk did, from its receipt: what moved on each loan of the
 * borrowing, and the loans it skipped or whose attempt failed. Only the
 * planned loans' skip events are read, since the skip event names a loan, not
 * a borrowing. Exported for tests.
 */
export function landedWalk(diamond: Address, step: Step, borrowingId: bigint, planned: ReadonlySet<bigint>, logs: readonly Log[]): Run {
  const run: Run = { step, borrowingId, moved: [], skipped: [] };
  const wanted = step === 'topUp' ? [1] : [2, 3];
  for (const { name, args } of eventsOf(diamond, logs)) {
    const loanId = args.loanId as bigint | undefined;
    if (name === 'StandingInstructionSkipped' || name === 'StandingInstructionAttemptFailed') {
      if (loanId === undefined || !planned.has(loanId) || !wanted.includes(Number(args.instruction))) continue;
      if (name === 'StandingInstructionSkipped') {
        run.skipped.push(describeSkip({ loanId, reason: Number(args.reason), missing: BigInt((args.missing as bigint | undefined) ?? 0n), instruction: Number(args.instruction) }));
      } else {
        run.skipped.push(`loan ${loanId} ${INSTRUCTION_NAMES.get(Number(args.instruction)) ?? ''}: the attempt failed (${String(args.inner)})`);
      }
      continue;
    }
    if (args.borrowingId !== borrowingId) continue;
    if (step === 'topUp' && name === 'CollateralTopUpRun') run.moved.push(`${loanId}:${args.amount}`);
    if (step === 'payments' && name === 'InterestPaidFromReserve') run.moved.push(`${loanId}:${args.amount}`);
    if (step === 'payments' && name === 'DueRepaymentRun') run.moved.push(`${loanId}:${args.amount} repaid`);
  }
  return run;
}

/** The walks held after landing having moved nothing, `step:borrowingId` to
 *  the unix second they may be tried again, with every lapsed hold dropped. */
export function liveHolds(raw: string | undefined, now: bigint): Map<string, bigint> {
  const out = new Map<string, bigint>();
  if (raw === undefined || raw === '') return out;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v !== 'string' || !/^\d+$/.test(v)) continue;
      const until = BigInt(v);
      if (until > now) out.set(k, until);
    }
  } catch {
    // An unreadable record holds nothing: at worst one walk lands again.
  }
  return out;
}

export const encodeHolds = (holds: ReadonlyMap<string, bigint>) => JSON.stringify(Object.fromEntries([...holds].map(([k, v]) => [k, v.toString()])));

/** One chain's run. Exported for tests. */
export async function standingInstructionsOnce(chainId: number, diamond: Address, deps: StandingInstructionsDeps): Promise<StandingInstructionsReport> {
  const sender = new StepSender(
    {
      pass: 'standingInstructions',
      abi: ABI,
      maxSends: MAX_SENDS_PER_RUN,
      stepBudgets: STEP_SENDS,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: new Set(),
      pausedRefusal: PAUSED_REFUSAL,
      unrecorded: new Set(REFUSALS.keys()),
      describe: (s) => `borrowing ${s}`,
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: StandingInstructionsReport = {
    chainId,
    named: 0,
    due: 0,
    ran: [],
    held: [],
    declined: [],
    deferred: 0,
    refused: sender.refused,
    unread: sender.unread,
    stopped: null,
  };
  const r = new PassReader(deps, deps.sendDeadline, diamond, ABI, 'standingInstructions');
  try {
    // The RPC must answer for this chain: a deterministic deployment can put
    // a Diamond at the same address on another chain.
    let served: number;
    try {
      served = await r.call('the chain id', (c) => c.getChainId());
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      return { ...report, skipped: `the RPC's chain id could not be read (${shortErr(err)})` };
    }
    if (served !== chainId) return { ...report, skipped: `the RPC configured for chain ${chainId} serves chain ${served}` };
    await runWalks(r, sender, report, chainId, diamond, deps);
  } catch (err) {
    if (!(err instanceof PastRunDeadline)) throw err;
    sender.noteUnread('run', 'the run deadline passed during its reads');
  }
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}

async function runWalks(
  r: PassReader,
  sender: StepSender,
  report: StandingInstructionsReport,
  chainId: number,
  diamond: Address,
  deps: StandingInstructionsDeps,
): Promise<void> {
  const page = await readLedgerRotation<bigint>({
    ledger: deps.ledger,
    cursors: deps.cursors,
    chainId,
    kinds: [SET_EVENT],
    floorItem: FLOOR_ITEM,
    nextItem: NEXT_ITEM,
    limit: PAGE,
    cutoff: r.cutoff,
    nominee: (row) => {
      const raw = String(row.args.borrowingId ?? '');
      return /^\d+$/.test(raw) && raw !== '0' ? BigInt(raw) : null;
    },
    id: (k) => k.toString(),
  });
  if (page === null) {
    sender.noteUnread('run', 'the event ledger of standing instructions');
    return;
  }
  const borrowings = page.nominees;
  report.named = borrowings.length;
  const finished = new Set<bigint>();
  // A paused chain must not report a working runner even on an empty page.
  if (await r.one<boolean>('paused')) {
    report.paused = true;
    report.held.push('every walk: the platform is paused');
    return;
  }
  if (borrowings.length > 0) {
    const block = await r.call("the chain's clock", (c) => c.getBlock());
    const now = block.timestamp;
    // One read a borrowing, at one block: the contract's own plan of each walk.
    const plans = await r.many(borrowings.map((b) => ({ functionName: 'getBorrowingReserve', args: [b, zeroAddress] })), 'plans', block.number);
    const holdsRaw = (await deps.cursors.get([HOLDS_ITEM])).get(HOLDS_ITEM);
    const holds = liveHolds(holdsRaw, now);
    const work: { id: bigint; step: Step; planned: Set<bigint> }[] = [];
    borrowings.forEach((id, j) => {
      const plan = plans[j] as BorrowingPlan | undefined;
      if (plan === undefined) {
        sender.noteUnread(`borrowing:${id}`, 'its plan');
        return;
      }
      if (borrowingFinished(plan)) {
        finished.add(id);
        return;
      }
      const verdict = borrowingVerdict(plan);
      for (const h of verdict.held) if (deps.armed.has(h.step)) report.held.push(`${h.step} borrowing ${id}: ${h.why}`);
      for (const step of verdict.send) {
        if (!deps.armed.has(step)) continue;
        const until = holds.get(`${step}:${id}`);
        if (until !== undefined) {
          report.held.push(`${step} borrowing ${id}: landed moving nothing on an earlier run; tried again from ${until}`);
          continue;
        }
        const planned = new Set<bigint>(
          step === 'topUp'
            ? [...plan.topUpsNow.map((x) => x.loanId), ...plan.topUpSkipsNow.map((x) => x.loanId)]
            : [...plan.paymentsNow.map((x) => x.loanId), ...plan.paymentSkipsNow.map((x) => x.loanId)],
        );
        work.push({ id, step, planned });
      }
    });
    report.due = work.length;
    // Top-ups first: a falling health factor is the urgent one. Within a step,
    // each run starts elsewhere on the list (`attemptOrder`), so a refusal
    // that costs only a simulation never holds a later borrowing back for good.
    const holdsBefore = encodeHolds(holds);
    for (const step of STEPS) {
      const ofStep = work.filter((w) => w.step === step);
      for (const j of attemptOrder(ofStep.length, deps.visit)) {
        const { id, planned } = ofStep[j];
        if (sender.stopped || sender.budgetReached.has(step)) {
          report.deferred += 1;
          continue;
        }
        // eslint-disable-next-line no-await-in-loop
        const res = await sender.call(step, String(id), FUNCTION_OF[step], [id]);
        if (res === 'landed') {
          const run = landedWalk(diamond, step, id, planned, sender.receipt?.logs ?? []);
          report.ran.push(run);
          if (run.moved.length === 0) holds.set(`${step}:${id}`, now + BigInt(SKIP_HOLD_SEC));
          continue;
        }
        if (res === 'skipped') {
          if (sender.budgetReached.has(step)) report.deferred += 1;
          continue;
        }
        const words = REFUSALS.get(res);
        if (words !== undefined) report.declined.push(`${step} borrowing ${id}: ${words}`);
      }
    }
    const holdsAfter = encodeHolds(holds);
    if (holdsAfter !== holdsBefore || (holdsRaw ?? '') !== holdsAfter) {
      // Unwritten, a walk that moves nothing may land once more on a later run.
      await deps.cursors.put(HOLDS_ITEM, holdsAfter);
    }
  }
  // A row is finished when its borrowing carries no instruction (or does not
  // exist): a cleared and re-set instruction is a fresh row. At the finalized
  // block that is read there. A lift the read cutoff ends leaves the floor
  // where it is, for the next run.
  try {
    await page.liftFloor(r.finalized, (id) => finished.has(id), async (ids, block) => {
      const finals = await r.many(ids.map((id) => ({ functionName: 'getBorrowingReserve', args: [id, zeroAddress] })), 'final', block.number);
      const done = new Set(ids.filter((_, j) => finals[j] !== undefined && borrowingFinished(finals[j] as BorrowingPlan)));
      return (id) => done.has(id);
    });
  } catch (err) {
    if (!(err instanceof PastRunDeadline)) throw err;
    sender.noteUnread('run', 'the finalized borrowings that would move the floor (the read cutoff passed)');
  }
}
