// apps/keeper/src/positionUpkeep.ts
//
// #3097 — the POSITION UPKEEP pass: the permissionless step on a single loan
// that nothing else calls on a schedule. Each is open to anyone;
// without a keeper it waits for someone to make the call by hand.
//
// Per chain, per run (every hour):
//
//   RENTAL DEDUCTION — `RepayPeriodicFacet.autoDeductDaily(loanId)` for an
//      NFT rental whose next agreed day has elapsed. The day's fee comes out
//      of the renter's own prepayment (already in the renter's vault since
//      acceptance) and is split between the CURRENT lender-position holder and
//      the treasury at the loan's own snapshotted rate; the deduction that
//      uses the last agreed day closes the rental as repaid and leaves the
//      buffer to the renter. Without it the lender is paid only when the
//      renter repays, and a fully used rental is never closed. Candidates are
//      one window of the active-loan list at one pinned block
//      (`activeLoanWindow.ts`), walked a window per run on a larger book, and
//      read from each loan's own record at that block. A loan is sent only
//      when that record shows a day due: an NFT rental, active, its deduction
//      clock at or after its start, a whole day since its last deduction, an
//      agreed day still unused, and a prepayment that covers the day. The
//      pass never charges past the agreed term (the contract leaves rent past
//      maturity to the late fee, never to extra rent days), and never touches
//      a loan whose deduction clock is behind its start (a legacy record,
//      which the contract would charge again and again without the consumed
//      days moving). One deduction per loan per run, so a loan several days
//      behind catches up a day an hour.
// Every call is simulated on the current state first and sent only when the
// simulation succeeds; each waits for its receipt before the next
// (`stepSender.ts`). Outcomes are read from the receipts' own events
// (`AutoDailyDeducted`) and, for a closing deduction, the loan's status after
// it.
//
// The backstop fill this pass once also ran is gone with the backstop itself
// (#4137): the platform never lends.
//
// Not here: `ConsolidationFacet.consolidateCollateralToHolder` /
// `consolidatePrincipalToHolder`. Both refuse every caller but the current
// position holder (`NotNFTOwner`), so no keeper call can take; #3097 holds
// them for a contract decision.
//
// Gated by KEEPER_ENABLED + POSITION_UPKEEP_ENABLED. Ships disarmed.

import { createPublicClient, decodeEventLog, http, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM, LoanFacetABI, RepayPeriodicFacetABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline } from './batchRead';
import { shortErr } from './callErrors';
import { readActiveWindow, scanCutoffs, type ScanWindow } from './activeLoanWindow';
import { PassReader } from './passReader';
import { pickBatch } from './rotate';
import { runIndex } from './runWindow';
import { d1ScanCursors, type ScanCursors } from './scanCursors';
import { StepSender } from './stepSender';

const pick = (abi: unknown, names: readonly string[]): Abi =>
  (abi as Abi).filter((x) => (x.type === 'function' || x.type === 'event') && names.includes(x.name)) as Abi;

export const ABI = [
  ...pick(RepayPeriodicFacetABI, ['autoDeductDaily', 'AutoDailyDeducted']),
  ...pick(LoanFacetABI, ['getLoanDetails']),
  // Every error the Diamond can revert with, so a refusal is named, not hex.
  ...DIAMOND_ABI_VIEM.filter((x) => x.type === 'error'),
] as Abi;

/** The pass's cadence, in seconds; the scheduler reads it from here. A rental
 *  day is due once a day, so an hour is not material to it. */
export const PASS_CADENCE_SEC = 60 * 60;
/** The run's sends, per chain. */
export const MAX_DEDUCTIONS_PER_RUN = 8;
export const RECEIPT_TIMEOUT_MS = 30_000;

/** `LibVaipakam.ONE_DAY`. */
export const ONE_DAY = 86_400n;
/** `LibVaipakam.LoanStatus`. */
const LOAN_ACTIVE = 0;
const LOAN_REPAID = 1;
/** `LibVaipakam.AssetType.ERC20`: a loan whose lent asset is an ERC-20 is
 *  not a rental. */
const ASSET_ERC20 = 0;

export const PAUSED_REFUSAL = 'EnforcedPause';
/** The contract's refusals of a deduction that describe the loan, not the
 *  deployment: named on the run's line, and tried again on a later run. */
export const RENTAL_REFUSALS: ReadonlyMap<string, string> = new Map([
  ['NotDailyYet', 'its next day has not elapsed at the current block'],
  ['InsufficientPrepay', 'its prepayment no longer covers a day'],
  ['InvalidLoanStatus', 'no longer active'],
  ['NotNFTRental', 'not an NFT rental'],
]);
/** What one chain's run reads and signs with. Injected so a run is testable. */
export interface PositionUpkeepDeps {
  /** Deadline-bound client: single reads and simulations. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the deadline themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  cursors: ScanCursors;
  /** Which run this is (`runIndex`): the active-list window. */
  visit: number;
}

export interface Deduction {
  loanId: bigint;
  /** The fee the receipt's `AutoDailyDeducted` names; null when the receipt
   *  read held no such event. */
  fee: bigint | null;
  /** Whether the rental closed as repaid: true or false from the loan's
   *  status after the deduction, read for EVERY landed deduction, or
   *  'unknown' when that read could not finish (the run's unread list says
   *  why). Never inferred from the scanned day count: another caller may have
   *  deducted a day between the scan and this call, so a deduction the scan
   *  saw as an ordinary day can be the one that closes the rental. */
  closed: boolean | 'unknown';
}

/** What a run did on one chain: its log line's figures, and what tests read. */
export interface PositionUpkeepReport {
  chainId: number;
  skipped?: string;
  window: ScanWindow | null;
  /** Rentals in the window with a day due on their own record. */
  rentalsDue: number;
  deducted: Deduction[];
  /** Rentals in the window held back on their own record, with why. */
  rentalsHeld: string[];
  /** Rentals the contract declined for a reason of the loan's own. */
  rentalsDeclined: string[];
  /** Due rentals left for a later run by the run's share of sends. */
  deferred: number;
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
}

export async function runPositionUpkeep(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'positionUpkeep', 'POSITION_UPKEEP_ENABLED')) return;
  const sendDeadline = tick.deadlineMs;
  const visit = runIndex(tick, PASS_CADENCE_SEC * 1000);
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  // Chains side by side (runWindow.ts, rule 1): each has its own nonce lane.
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      try {
        const plain = createPublicClient({ transport: http(chain.rpc) }) as PublicClient;
        const client = deadlineClient(plain, sendDeadline);
        const report = await positionUpkeepOnce(chain.id, chain.diamond as Address, {
          client,
          readClient: plain,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          cursors: d1ScanCursors(env.KEEPER_DB, chain.id, chain.diamond as string, 'positionUpkeep'),
          visit,
        });
        console.log(describeReport(report));
      } catch (err) {
        console.error(`[keeper] positionUpkeep chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}

/** The run's one line for a chain. */
export function describeReport(r: PositionUpkeepReport): string {
  if (r.skipped) return `[keeper] positionUpkeep chain=${r.chainId}: not worked this run: ${r.skipped}`;
  const deducted = r.deducted
    .map((d) => `${d.loanId}${d.fee === null ? '(fee unread)' : `(${d.fee})`}${d.closed === true ? ' closed' : d.closed === false ? ' open' : ' closure-unknown'}`)
    .join(',');
  const parts = [
    `[keeper] positionUpkeep chain=${r.chainId}`,
    ...(r.window ? [`window=${r.window.index + 1}/${r.window.count} of ${r.window.total} active`] : []),
    `rentals-due=${r.rentalsDue}`,
    `deducted=${deducted || 'none'}`,
    ...(r.rentalsHeld.length > 0 ? [`rentals-held=${r.rentalsHeld.join('; ')}`] : []),
    ...(r.rentalsDeclined.length > 0 ? [`rentals-declined=${r.rentalsDeclined.join('; ')}`] : []),
    ...(r.deferred > 0 ? [`deferred=${r.deferred} (taken on later runs)`] : []),
    ...(r.refused.size > 0 ? [`refused=${[...r.refused].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.unread.size > 0 ? [`unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ];
  return parts.join(' ');
}

/** The fields of a loan record the pass reads. */
export interface RentalLoan {
  status: number;
  assetType: number;
  principal: bigint;
  startTime: bigint;
  durationDays: bigint;
  prepayAmount: bigint;
  lastDeductTime: bigint;
}

/** What the pass makes of one loan of the window (`rentalVerdict`). */
export type RentalVerdict =
  /** Not a live rental: an ERC-20 loan, or one no longer active. */
  | { kind: 'none' }
  /** A live rental whose next day has not elapsed. */
  | { kind: 'not-due' }
  /** A live rental held back on its own record, and why. */
  | { kind: 'held'; why: string }
  /** A day is due; `lastDay` when it is the last agreed day, whose deduction
   *  closes the rental. */
  | { kind: 'due'; lastDay: boolean };

/**
 * What the pass makes of a loan, from its own record at `now`. Exported for
 * tests. Three checks mirror the contract's own (an active rental, a whole
 * day elapsed, a prepayment that covers it) only so the pass spends no
 * simulation on a loan they rule out. Two the contract does not make keep the
 * keeper from charging what the agreement does not owe: no day past the
 * agreed term, and no loan whose deduction clock is behind its start. The
 * contract still decides every loan due here.
 */
export function rentalVerdict(loan: RentalLoan, now: bigint): RentalVerdict {
  if (Number(loan.status) !== LOAN_ACTIVE || Number(loan.assetType) === ASSET_ERC20) return { kind: 'none' };
  const start = BigInt(loan.startTime);
  const last = BigInt(loan.lastDeductTime);
  // The contract counts consumed days from `lastDeductTime - startTime` and
  // reads a clock at or before the start as nothing consumed, while each
  // deduction still moves the clock a day: a record behind its start would be
  // charged day after day with the consumed count standing still.
  if (last < start) return { kind: 'held', why: 'its deduction clock is behind its start (a legacy record; left for an operator)' };
  const term = BigInt(loan.durationDays);
  const consumed = (last - start) / ONE_DAY;
  if (consumed >= term) return { kind: 'held', why: 'every agreed day is already paid (rent past the term is the late fee, never a deduction)' };
  if (now < last + ONE_DAY) return { kind: 'not-due' };
  if (BigInt(loan.principal) > BigInt(loan.prepayAmount)) return { kind: 'held', why: 'its prepayment no longer covers a day (left to the default path)' };
  return { kind: 'due', lastDay: consumed + 1n >= term };
}

/** One chain's run. Exported for tests. */
export async function positionUpkeepOnce(chainId: number, diamond: Address, deps: PositionUpkeepDeps): Promise<PositionUpkeepReport> {
  const sender = new StepSender(
    {
      pass: 'positionUpkeep',
      abi: ABI,
      maxSends: MAX_DEDUCTIONS_PER_RUN,
      stepBudgets: { deduct: MAX_DEDUCTIONS_PER_RUN },
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: new Set(),
      pausedRefusal: PAUSED_REFUSAL,
      unrecorded: new Set([...RENTAL_REFUSALS.keys()]),
      describe: (s) => String(s),
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: PositionUpkeepReport = {
    chainId,
    window: null,
    rentalsDue: 0,
    deducted: [],
    rentalsHeld: [],
    rentalsDeclined: [],
    deferred: 0,
    refused: sender.refused,
    unread: sender.unread,
    stopped: null,
  };
  const r = new PassReader(deps, deps.sendDeadline, diamond, ABI, 'positionUpkeep');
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
    await deductRentals(r, sender, report, diamond, deps);
  } catch (err) {
    if (!(err instanceof PastRunDeadline)) throw err;
    sender.noteUnread('run', 'the run deadline passed during its reads');
  }
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}

// ─── Rental deduction ───────────────────────────────────────────────────────

async function deductRentals(r: PassReader, sender: StepSender, report: PositionUpkeepReport, diamond: Address, deps: PositionUpkeepDeps): Promise<void> {
  // The window stops a stage reserve before the loan reads that follow it.
  let scan: Awaited<ReturnType<typeof readActiveWindow>>;
  try {
    scan = await readActiveWindow(deps.readClient, diamond, deps.visit, scanCutoffs(r.cutoff).window);
  } catch (err) {
    if (err instanceof PastRunDeadline) {
      sender.noteUnread('deduct', 'the active-loan window (the read cutoff passed)');
      return;
    }
    sender.noteUnread('deduct', `the active-loan window (${shortErr(err)})`);
    return;
  }
  report.window = scan.window;
  if (scan.ids.length === 0) return;
  let now: bigint;
  let loans: unknown[];
  try {
    now = (await r.call("the window block's time", (c) => c.getBlock({ blockNumber: scan.blockNumber }))).timestamp;
    loans = await r.many(scan.ids.map((id) => ({ functionName: 'getLoanDetails', args: [id] })), 'loans', scan.blockNumber);
  } catch (err) {
    if (err instanceof PastRunDeadline) {
      sender.noteUnread('deduct', "the window's loan records (the read cutoff passed)");
      return;
    }
    sender.noteUnread('deduct', `the window's loan records (${shortErr(err)})`);
    return;
  }
  const due: { id: bigint; lastDay: boolean }[] = [];
  let unread = 0;
  scan.ids.forEach((id, i) => {
    const loan = loans[i] as RentalLoan | undefined;
    if (loan === undefined) {
      unread += 1;
      return;
    }
    const v = rentalVerdict(loan, now);
    if (v.kind === 'held') report.rentalsHeld.push(`loan ${id}: ${v.why}`);
    else if (v.kind === 'due') due.push({ id, lastDay: v.lastDay });
  });
  if (unread > 0) sender.noteUnread('deduct', `the records of ${unread} loan(s) in the window`);
  report.rentalsDue = due.length;
  // Rotated by this window's own visit count (ScanWindow.round), so each
  // visit to it takes the next batch however many windows the book has.
  const { picked, deferred } = pickBatch(due, scan.window.round, MAX_DEDUCTIONS_PER_RUN);
  report.deferred = deferred.length;
  for (const { id } of picked) {
    if (sender.stopped) break;
    // eslint-disable-next-line no-await-in-loop
    const res = await sender.call('deduct', String(id), 'autoDeductDaily', [id]);
    if (res === 'landed') {
      // A landed deduction is recorded from its receipt BEFORE any further
      // read, so a read that cannot finish never drops a charge that
      // happened from the run's report.
      const d: Deduction = { loanId: id, fee: deductedFee(diamond, id, sender.receipt?.logs ?? []), closed: 'unknown' };
      report.deducted.push(d);
      // Whether it closed the rental is said from the loan's status after it,
      // for every landed deduction: the scan's day count is not authoritative,
      // because another caller may have deducted a day since. Unread (the read
      // cutoff passed, or the RPC did not answer), it stays 'unknown' and the
      // run says why.
      try {
        // eslint-disable-next-line no-await-in-loop
        const after = await r.one<RentalLoan>('getLoanDetails', [id]);
        d.closed = Number(after.status) === LOAN_REPAID;
      } catch (err) {
        sender.noteUnread(`deduct:${id}`, `its status after the deduction (${shortErr(err)})`);
      }
      continue;
    }
    const words = RENTAL_REFUSALS.get(res);
    if (words !== undefined) report.rentalsDeclined.push(`loan ${id}: ${words}`);
  }
}

type Log = { address: Address; data: Hex; topics: readonly Hex[] };

function eventsOf(diamond: Address, name: string, logs: readonly Log[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      if (ev.eventName === name) out.push(ev.args as unknown as Record<string, unknown>);
    } catch {
      // Another event of the transaction.
    }
  }
  return out;
}

/** The fee a landed deduction took, from its own `AutoDailyDeducted` event;
 *  null when the receipt holds none for this loan. Exported for tests. */
export function deductedFee(diamond: Address, loanId: bigint, logs: readonly Log[]): bigint | null {
  const a = eventsOf(diamond, 'AutoDailyDeducted', logs).find((x) => x.loanId === loanId);
  return a === undefined ? null : (a.dayFeeDeducted as bigint);
}
