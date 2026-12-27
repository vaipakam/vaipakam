// apps/keeper/src/fallbackEnd.ts
//
// #3865 — the FALLBACK END pass: the keeper's backing for the dated end of a
// loan left in the fallback state.
//
// When every swap route fails on a liquidation or a time-based default, the
// loan enters the fallback state: its collateral stays in the borrower's vault
// under the loan's lien, split between the lender, the treasury and the
// borrower as the contract recorded it. #3865 gives that state a dated end
// (`FallbackCustodyFacet.getFallbackEnd`: the entry time, the wait in force,
// the end date and whether it may be finished now). After the end anyone may
// call `finishFallbackInKind(loanId)`, which applies the recorded split as it
// stands and makes the loan Defaulted. Nothing is sold and no wallet is paid:
// each part lands as a vault claim. Until something calls it, the loan stays
// in the fallback state, which keeps its collateral liened and its holders
// waiting, so the finish is a permissionless step that needs a keeper
// (`contracts/permissionless-steps.json`).
//
// Each run (hourly, in positionUpkeep's slot at :36, after its steps: every
// minute of the hour already carries a staggered pass), per chain with a
// Diamond:
//
//   1. Check the RPC serves this chain, and that the Diamond answers
//      `getFallbackEnd`. A Diamond from before #3865 refuses it, and the run
//      says so rather than sending a call that would revert.
//   2. One window of the active-loan list at a pinned block (the list holds
//      FallbackPending loans), and the block's time. `getFallbackEnd` for each
//      loan at that block: a loan with an end date is in the fallback state.
//   3. FINISH (sub-step, FALLBACK_FINISH_ENABLED): each loan the contract
//      reports finishable, at most MAX_FINISHES_PER_RUN, simulated first. A
//      landed call counts as finished only when its receipt carries the
//      loan's `FallbackFinishedInKind`. A loan another caller finished first
//      (`FallbackNotFinishable`), or whose lender leg was parked between the
//      read and the send (`FallbackLenderLegParked`), is a race, not a fault.
//      A loan past its end that the contract does NOT report finishable (the
//      protocol paused, a parked lender leg, a legacy custody row) is skipped
//      and counted as held past its end; the keeper never sends for it.
//   4. NOTICES (with the pass flag): held while the protocol is paused, since
//      paused time moves every date later. Otherwise, for each loan in the
//      fallback state whose end has not come, the stage by the time left at
//      the block: more than a week → 'entered', more than a day → 'week',
//      else 'day'. Both position holders (the lender and borrower position
//      tokens' live owners) are told once per stage, at most
//      MAX_NOTICES_PER_RUN a run; a holder first seen late is told from the
//      current stage, never the ones it missed. The highest stage sent is kept
//      per (loan, episode, role, holder) in the keeper's private database
//      (`keeper_fallback_alert`), and is not stamped when no channel took the
//      notice and one may next run.
//
// The notice names the date as it stands and that it may still move. It names
// no amount: the split is the contract's record. The "message me before a
// payment comes due" opt-out (`notify_maturity_approaching`) is deliberately
// NOT applied: the end of the fallback is not a payment due date, and a holder
// who opted out of payment reminders still needs to know their loan is about
// to be closed in kind.
//
// Telegram goes through the agent, which answers `off` when the holder linked
// no chat; Push goes only to a holder subscribed to the channel.
//
// Gated by KEEPER_ENABLED + FALLBACK_END_ENABLED (the reads and the notices);
// the finish sends also by FALLBACK_FINISH_ENABLED. Ships disarmed.

import { turnsOf } from './itemTurns';
import { decodeEventLog, type Abi, type Address, type Hex, type Log, type PublicClient } from 'viem';
import { AdminFacetABI, FallbackCustodyFacetABI, LoanFacetABI } from '@vaipakam/contracts/abis';
import type { FallbackRole, FallbackStage } from '@vaipakam/lib/telegramAlerts/message';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, subStepArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline, settledGroupedRead, type BatchResult } from './batchRead';
import { boundedCall } from './passReader';
import { classify, shortErr } from './callErrors';
import { readCutoffMs, priorStageCutoffMs, runIndex } from './runWindow';
import { walkFrom } from './rotate';
import { StepSender } from './stepSender';
import { readActiveWindow, scanCutoffs, type ScanWindow } from './activeLoanWindow';
import { AlertDelivery, delivered, worthRetrying, type DeliveryOutcome } from './alertDelivery';
import { listThresholdsForChain, type UserThresholds } from './db';
import { positionHolderCalls, positionHolderFrom, positionNftForDiamond, type PositionNftSurface } from './positionNft';
import { readClient } from './providers';

export const ABI = [...(FallbackCustodyFacetABI as Abi), ...(LoanFacetABI as Abi), ...(AdminFacetABI as Abi)] as Abi;

/** Hourly: a day-before notice lands within an hour of its mark, and a loan
 *  past its end waits at most an hour (plus its window's turn) for the
 *  finish. Runs in positionUpkeep's hourly slot (passSchedule.ts); this is
 *  the window rotation's period, and must equal that slot's cadence. */
export const PASS_CADENCE_SEC = 60 * 60;

/** Finish sends per chain per run. Each closes one loan; a chain with more
 *  finishable loans than this takes the rest on the next runs. */
export const MAX_FINISHES_PER_RUN = 5;

/** Notices per chain per run (one per holder per loan). */
export const MAX_NOTICES_PER_RUN = 50;

export const RECEIPT_TIMEOUT_MS = 30_000;

export const WEEK_SEC = 7 * 24 * 60 * 60;
export const DAY_SEC = 24 * 60 * 60;

/** Calls in one multicall of the per-loan reads. */
const READ_CHUNK = 100;

/** Another caller finished the loan, or its lender leg was parked, between
 *  the read and the send. A parked leg blocks the finish until it is
 *  collected, so the next run reads the loan as not finishable and skips it. */
const RACES: ReadonlySet<string> = new Set(['FallbackNotFinishable', 'FallbackLenderLegParked']);
const PAUSED_REFUSAL = 'EnforcedPause';

/** A stage's rank: what `keeper_fallback_alert.stage` stores. */
export const STAGE_RANK: Readonly<Record<FallbackStage, number>> = { entered: 1, week: 2, day: 3 };

/** One loan in the fallback state, as `getFallbackEnd` reported it. */
export interface PendingFallback {
  loanId: bigint;
  enteredAt: number;
  endAt: number;
  finishable: boolean;
}

/** Which notice was sent for one (loan, episode, role, holder). */
export interface NoticeKey {
  chainId: number;
  diamond: string;
  loanId: bigint;
  enteredAt: number;
  role: FallbackRole;
  holder: string;
}

/** The highest stage already sent per key, and the stamp. */
export interface NoticeStore {
  sentRank(key: NoticeKey): Promise<number>;
  markSent(key: NoticeKey, rank: number, nowSec: number): Promise<void>;
}

/** Sends one notice; says what each channel did. */
export type Notify = (n: { holder: Address; role: FallbackRole; loanId: bigint; stage: FallbackStage; endAt: number }) => Promise<DeliveryOutcome>;

/** One chain's run, as its log line states it. */
export interface FallbackEndReport {
  chainId: number;
  /** Why the chain was not worked this run, when it was not. */
  skipped?: string;
  window: ScanWindow | null;
  /** Loans in the window with an end date (in the fallback state). */
  pending: number;
  /** Of those, the ones the contract reports finishable now. */
  finishable: number;
  /** Past their end but not finishable per the contract (paused, a parked
   *  lender leg, a legacy custody row): skipped, never sent. */
  heldPastEnd: bigint[];
  /** Finishes this run sent and confirmed by the event. */
  finished: bigint[];
  /** Landed sends whose receipt carried no `FallbackFinishedInKind` for the loan. */
  finishUnconfirmed: bigint[];
  /** Finishable but not sent this run (the step off, the budget, the
   *  deadline or a stop); a later run reads them again. */
  finishDeferred: bigint[];
  finishOff: boolean;
  /** Why no notice was considered this run, when none was. */
  noticesNote: string | null;
  /** Notices a channel took. */
  noticesSent: number;
  /** Notices no channel could take now; tried again next run. */
  noticesRetry: number;
  /** Notices to a holder no channel can reach as things stand; not recorded,
   *  so each goes once one can. */
  noticesNoChannel: number;
  /** Notices due but over this run's cap; the next run sends them. */
  noticesDeferred: number;
  /** Loans whose positions' holders were not read this run. */
  holdersUnread: number;
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
}

export interface FallbackEndDeps {
  /** The deadline-bound client: chain id, the probe, the block. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the cutoff themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  visit: number;
  finishArmed: boolean;
  noticesArmed: boolean;
  /** One window of the active list, read at one block by `cutoff`. */
  window: (cutoff: number) => Promise<{ ids: bigint[]; blockNumber: bigint; window: ScanWindow }>;
  /** The chain's position-NFT surface (the holders' reads). */
  positions: () => PositionNftSurface;
  store: NoticeStore;
  notify: Notify;
}

/** The notice due for a loan whose end is `endAt`, at chain time `nowSec`, or
 *  null once the end has come (the finish, not a notice, is next). Pure. */
export function stageFor(endAt: number, nowSec: number): FallbackStage | null {
  const left = endAt - nowSec;
  if (left <= 0) return null;
  if (left > WEEK_SEC) return 'entered';
  if (left > DAY_SEC) return 'week';
  return 'day';
}

/** A `getFallbackEnd` result as a pending loan, null when the loan is not in
 *  the fallback state (no end date), undefined when the read did not come
 *  back. Pure. */
export function pendingFrom(loanId: bigint, read: BatchResult | undefined): PendingFallback | null | undefined {
  if (read?.status !== 'success') return undefined;
  const [enteredAt, , endAt, finishable] = read.result as readonly [bigint, bigint, bigint, boolean];
  if (endAt === 0n) return null;
  return { loanId, enteredAt: Number(enteredAt), endAt: Number(endAt), finishable };
}

/** Whether a landed finish's receipt carries the loan's
 *  `FallbackFinishedInKind`, emitted by `diamond`. Pure. */
export function finishedBy(diamond: Address, loanId: bigint, logs: readonly Log[]): boolean {
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    let ev;
    try {
      ev = decodeEventLog({ abi: ABI, data: log.data as Hex, topics: log.topics as [Hex, ...Hex[]] });
    } catch {
      continue;
    }
    if (ev.eventName !== 'FallbackFinishedInKind') continue;
    if ((ev.args as unknown as { loanId: bigint }).loanId === loanId) return true;
  }
  return false;
}

export async function runFallbackEnd(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'fallbackEnd', 'FALLBACK_END_ENABLED')) return;
  const finishArmed = subStepArmed(env, 'fallbackEnd', 'step 3 (finish in kind)', 'FALLBACK_FINISH_ENABLED');
  const sendDeadline = tick.deadlineMs;
  const visit = runIndex(tick, PASS_CADENCE_SEC * 1000);
  const alerts = new AlertDelivery(env);
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  // Chains side by side (runWindow.ts, rule 1): each has its own nonce lane.
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      try {
        const plain = readClient(chain.providers);
        const client = deadlineClient(plain, sendDeadline);
        const diamond = chain.diamond as Address;
        const report = await fallbackEndOnce(chain.id, diamond, {
          client,
          readClient: plain,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          visit,
          finishArmed,
          noticesArmed: true,
          window: (cutoff) => readActiveWindow(plain, diamond, visit, cutoff),
          positions: () => positionNftForDiamond(diamond),
          store: d1NoticeStore(env.KEEPER_DB),
          notify: notifierFor(env, chain, alerts),
        });
        console.log(describeReport(report));
      } catch (err) {
        console.error(`[keeper] fallbackEnd chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
  alerts.disclose('fallbackEnd');
}

/** The notices' sender for one chain: Telegram as data through the agent,
 *  Push to a holder subscribed to the channel. The subscriptions are read
 *  once per chain run, on the first notice. */
function notifierFor(env: Env, chain: ChainConfig, alerts: AlertDelivery): Notify {
  let subs: Promise<Map<string, UserThresholds>> | null = null;
  return async ({ holder, role, loanId, stage, endAt }) => {
    subs ??= listThresholdsForChain(env.DB, chain.id).then((rows) => new Map(rows.map((r) => [r.wallet.toLowerCase(), r])));
    const sub = (await subs).get(holder.toLowerCase());
    return alerts.deliver({
      diamond: chain.diamond as string,
      message: { chainId: chain.id, wallet: holder.toLowerCase(), alert: { kind: 'fallbackEnd', loanId: Number(loanId), role, stage, endAt } },
      push: sub?.push_channel ? { subscriber: sub.wallet, locale: sub.locale ?? null, chainName: chain.name } : null,
    });
  };
}

/** The notice record in the keeper's private database. */
export function d1NoticeStore(db: D1Database): NoticeStore {
  return {
    async sentRank(k) {
      const row = await db
        .prepare(
          `SELECT stage FROM keeper_fallback_alert
             WHERE chain_id = ?1 AND diamond = ?2 AND loan_id = ?3 AND entered_at = ?4 AND role = ?5 AND holder = ?6`,
        )
        .bind(k.chainId, k.diamond.toLowerCase(), Number(k.loanId), k.enteredAt, k.role, k.holder.toLowerCase())
        .first<{ stage: number }>();
      return row?.stage ?? 0;
    },
    async markSent(k, rank, nowSec) {
      await db
        .prepare(
          `INSERT INTO keeper_fallback_alert (chain_id, diamond, loan_id, entered_at, role, holder, stage, sent_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
           ON CONFLICT (chain_id, diamond, loan_id, entered_at, role, holder)
             DO UPDATE SET stage = MAX(stage, excluded.stage), sent_at = excluded.sent_at`,
        )
        .bind(k.chainId, k.diamond.toLowerCase(), Number(k.loanId), k.enteredAt, k.role, k.holder.toLowerCase(), rank, nowSec)
        .run();
    },
  };
}

/** The run's one line for a chain. */
export function describeReport(r: FallbackEndReport): string {
  const head = `[keeper] fallbackEnd chain=${r.chainId}`;
  const unread = r.unread.size > 0 ? ` unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}` : '';
  if (r.skipped) return `${head}: not worked this run: ${r.skipped}${unread}`;
  const w = r.window;
  const parts = [
    head,
    w ? `window=${w.index + 1}/${w.count} active=${w.total}` : 'window=unread',
    `in-fallback=${r.pending}`,
    `finishable=${r.finishable}`,
    ...(r.heldPastEnd.length > 0
      ? [`held-past-end=${r.heldPastEnd.join(',')} (not finishable: paused, a parked lender leg or a legacy row)`]
      : []),
    `finished=${r.finished.length}${r.finished.length > 0 ? ` (loans ${r.finished.join(',')})` : ''}`,
    ...(r.finishUnconfirmed.length > 0 ? [`landed-without-event=${r.finishUnconfirmed.join(',')}`] : []),
    ...(r.finishDeferred.length > 0
      ? [`finish-${r.finishOff ? 'off (FALLBACK_FINISH_ENABLED unset)' : 'deferred'}=${r.finishDeferred.join(',')}`]
      : []),
    r.noticesNote
      ? `notices=held (${r.noticesNote})`
      : `notices sent=${r.noticesSent} retry=${r.noticesRetry} no-channel=${r.noticesNoChannel}${r.noticesDeferred > 0 ? ` deferred=${r.noticesDeferred}` : ''}`,
    ...(r.holdersUnread > 0 ? [`holders-unread=${r.holdersUnread} loan(s)`] : []),
    ...(r.refused.size > 0 ? [`refused=${[...r.refused].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(unread ? [unread.trim()] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ];
  return parts.join(' ');
}

/** One chain's run. Exported for tests. */
export async function fallbackEndOnce(chainId: number, diamond: Address, deps: FallbackEndDeps): Promise<FallbackEndReport> {
  const sender = new StepSender(
    {
      pass: 'fallbackEnd',
      abi: ABI,
      maxSends: MAX_FINISHES_PER_RUN,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: RACES,
      pausedRefusal: PAUSED_REFUSAL,
      describe: (s) => `loan ${s}`,
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: FallbackEndReport = {
    chainId,
    window: null,
    pending: 0,
    finishable: 0,
    heldPastEnd: [],
    finished: [],
    finishUnconfirmed: [],
    finishDeferred: [],
    finishOff: !deps.finishArmed,
    noticesNote: deps.noticesArmed ? null : 'the notices are off this run',
    noticesSent: 0,
    noticesRetry: 0,
    noticesNoChannel: 0,
    noticesDeferred: 0,
    holdersUnread: 0,
    refused: sender.refused,
    unread: sender.unread,
    stopped: null,
  };
  // Stages, latest first (runWindow.ts, rule 3): the per-loan reads by the
  // read cutoff, which reserves the sends' time; the window and its own reads
  // before that; the chain id and the probe a stage before the window.
  const readCutoff = readCutoffMs(deps.sendDeadline);
  const cutoffs = scanCutoffs(readCutoff);
  const probeCutoff = priorStageCutoffMs(cutoffs.window);
  const lateRun = 'the run deadline passed during its first reads';

  let served: number;
  try {
    served = await boundedCall(probeCutoff, 'the chain id', () => deps.client.getChainId());
  } catch (err) {
    return { ...report, skipped: err instanceof PastRunDeadline ? lateRun : `the RPC's chain id could not be read (${shortErr(err)})` };
  }
  if (served !== chainId) return { ...report, skipped: `the RPC configured for chain ${chainId} serves chain ${served}` };

  // Whether this Diamond carries the #3865 dated end. Loan 0 never exists,
  // and the view answers it with no date.
  try {
    await boundedCall(probeCutoff, 'the fallback end', () =>
      deps.client.readContract({ address: diamond, abi: ABI, functionName: 'getFallbackEnd', args: [0n] }),
    );
  } catch (err) {
    if (err instanceof PastRunDeadline) return { ...report, skipped: lateRun };
    const c = classify(err);
    return {
      ...report,
      skipped:
        'refused' in c
          ? `this Diamond does not answer getFallbackEnd (${c.refused}), so it carries no #3865 dated end`
          : `the fallback end could not be probed (${c.unread})`,
    };
  }

  let scan: Awaited<ReturnType<FallbackEndDeps['window']>>;
  let blockTime: number;
  try {
    scan = await deps.window(cutoffs.window);
    const block = await boundedCall(cutoffs.window, 'the window block', () => deps.client.getBlock({ blockNumber: scan.blockNumber }));
    blockTime = Number(block.timestamp);
  } catch (err) {
    return {
      ...report,
      skipped: err instanceof PastRunDeadline ? 'the active-loan window was not read by its stage cutoff' : `the active-loan window could not be read (${shortErr(err)})`,
    };
  }
  report.window = scan.window;
  if (scan.ids.length === 0) return report;

  const ends = await settledGroupedRead(
    deps.readClient,
    scan.ids,
    READ_CHUNK,
    (id) => [{ address: diamond, abi: ABI, functionName: 'getFallbackEnd', args: [id] }],
    `fallbackEnd ends chain=${chainId}`,
    cutoffs.reads,
    deps.visit,
    scan.blockNumber,
  );
  const pending: PendingFallback[] = [];
  let endsUnread = 0;
  for (const id of scan.ids) {
    const p = pendingFrom(id, ends.get(id)?.[0]);
    if (p === undefined) endsUnread += 1;
    else if (p !== null) pending.push(p);
  }
  if (endsUnread > 0) sender.noteUnread('ends', `the fallback end of ${endsUnread} loan(s)`);
  report.pending = pending.length;
  const finishable = pending.filter((p) => p.finishable);
  report.finishable = finishable.length;
  report.heldPastEnd = pending.filter((p) => !p.finishable && p.endAt <= blockTime).map((p) => p.loanId);

  // Step 3 — finish in kind.
  for (const p of walkFrom(finishable, deps.visit)) {
    if (!deps.finishArmed || sender.stopped) {
      report.finishDeferred.push(p.loanId);
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const res = await sender.call('finish', p.loanId.toString(), 'finishFallbackInKind', [p.loanId]);
    // Not sent: the send budget, the deadline, no key, a stop, or another
    // caller finished it first. A later run reads it again either way.
    if (res === 'skipped') {
      report.finishDeferred.push(p.loanId);
      continue;
    }
    if (res !== 'landed') continue;
    if (finishedBy(diamond, p.loanId, (sender.receipt?.logs ?? []) as Log[])) report.finished.push(p.loanId);
    else report.finishUnconfirmed.push(p.loanId);
  }

  // Step 4 — the notices.
  if (deps.noticesArmed) await sendNotices(chainId, diamond, deps, pending, blockTime, scan.blockNumber, scan.window.count, readCutoff, report);
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}

/** Step 4: tell each live holder of each loan whose end has not come. */
async function sendNotices(
  chainId: number,
  diamond: Address,
  deps: FallbackEndDeps,
  pending: readonly PendingFallback[],
  blockTime: number,
  blockNumber: bigint,
  windows: number,
  readCutoff: number,
  report: FallbackEndReport,
): Promise<void> {
  const due = pending
    .map((p) => ({ p, stage: stageFor(p.endAt, blockTime) }))
    .filter((d): d is { p: PendingFallback; stage: FallbackStage } => d.stage !== null && !d.p.finishable);
  if (due.length === 0) return;

  // Paused time moves every date later, so a date read now may be wrong.
  try {
    const paused = await boundedCall(readCutoff, 'the pause state', () =>
      deps.client.readContract({ address: diamond, abi: ABI, functionName: 'paused', blockNumber }),
    );
    if (paused) {
      report.noticesNote = 'the protocol is paused, so every end date is moving later';
      return;
    }
  } catch (err) {
    report.noticesNote = err instanceof PastRunDeadline ? 'the pause state was not read by the read cutoff' : `the pause state could not be read (${shortErr(err)})`;
    return;
  }

  let surface: PositionNftSurface;
  try {
    surface = deps.positions();
  } catch (err) {
    report.noticesNote = shortErr(err);
    return;
  }
  // The positions' token ids, then each token's live holder, at the block.
  const details = await settledGroupedRead(
    deps.readClient,
    due,
    READ_CHUNK,
    (d) => [{ address: diamond, abi: ABI, functionName: 'getLoanDetails', args: [d.p.loanId] }],
    `fallbackEnd loans chain=${chainId}`,
    readCutoff,
    deps.visit,
    blockNumber,
  );
  type Seat = { d: (typeof due)[number]; role: FallbackRole; tokenId: bigint };
  const seats: Seat[] = [];
  const unreadLoans = new Set<bigint>();
  for (const d of due) {
    const r = details.get(d)?.[0];
    if (r?.status !== 'success') {
      unreadLoans.add(d.p.loanId);
      continue;
    }
    const loan = r.result as { lenderTokenId: bigint; borrowerTokenId: bigint };
    seats.push({ d, role: 'lender', tokenId: loan.lenderTokenId }, { d, role: 'borrower', tokenId: loan.borrowerTokenId });
  }
  const holders = await settledGroupedRead(
    deps.readClient,
    seats,
    READ_CHUNK,
    (s) => {
      const c = positionHolderCalls(surface, s.tokenId);
      return [c.owner, c.retired];
    },
    `fallbackEnd holders chain=${chainId}`,
    readCutoff,
    deps.visit,
    blockNumber,
  );

  // A seat whose notice did not go, whatever the reason, goes after the others
  // (`itemTurns.ts`), so those nobody can receive never use up the run's cap.
  let sent = 0;
  const turns = turnsOf('fallbackEndNotice', chainId, diamond, { everyMs: PASS_CADENCE_SEC * 1000, windows });
  const seatId = (s: Seat) => `${s.d.p.loanId}:${s.d.p.enteredAt}:${s.role}`;
  for (const s of turns.order(seats, seatId)) {
    const [owner, retired] = holders.get(s) ?? [];
    if (owner?.status !== 'success' || retired?.status !== 'success') {
      unreadLoans.add(s.d.p.loanId);
      continue;
    }
    const holder = positionHolderFrom(owner.result as Hex, retired.result as boolean);
    if (holder === 'gone') continue;
    const key: NoticeKey = { chainId, diamond, loanId: s.d.p.loanId, enteredAt: s.d.p.enteredAt, role: s.role, holder };
    const rank = STAGE_RANK[s.d.stage];
    try {
      // eslint-disable-next-line no-await-in-loop
      if ((await deps.store.sentRank(key)) >= rank) continue;
    } catch (err) {
      report.unread.set('notice record', shortErr(err));
      continue;
    }
    if (sent >= MAX_NOTICES_PER_RUN) {
      report.noticesDeferred += 1;
      continue;
    }
    sent += 1;
    // eslint-disable-next-line no-await-in-loop
    const outcome = await deps.notify({ holder: holder as Address, role: s.role, loanId: s.d.p.loanId, stage: s.d.stage, endAt: s.d.p.endAt });
    // Its turn is taken whatever comes of it, and stays taken until the notice
    // is on record: a sent one that could not be recorded comes up again.
    turns.tried(seatId(s));
    if (!delivered(outcome)) {
      if (worthRetrying(outcome)) report.noticesRetry += 1;
      else report.noticesNoChannel += 1;
      continue;
    }
    report.noticesSent += 1;
    try {
      // eslint-disable-next-line no-await-in-loop
      await deps.store.markSent(key, rank, Math.floor(Date.now() / 1000));
      turns.done(seatId(s));
    } catch (err) {
      report.unread.set('notice stamp', shortErr(err));
    }
  }
  report.holdersUnread = unreadLoans.size;
}
