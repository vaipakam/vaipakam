// apps/keeper/src/sequencerRecord.ts
//
// #4003, #4455 — the SEQUENCER RECORD pass: the keeper's backing for the
// platform's own record of the L2 sequencer's outages
// (`SequencerOutageRecord`, pinned by the price guard).
//
// On a network that reports its sequencer's state (the guard has a
// `SequencerFeed`), a loan's late fee and end of grace leave out the time the
// sequencer was down, and the time its state could not be read. The record
// keeps both: every outage the feed's rounds show, taken in round by round,
// and every unreadable episode, from its first recorded failure to the first
// recorded good read. The feed keeps only the rounds of its current phase and
// may be replaced, so the record is what outlives it.
//
// One call does it all. `record()` takes no input: it records the state as it
// is now through the guard, then takes in the feed's rounds since the last one
// it holds, and says whether it recorded anything new. It refuses a caller
// that cannot hand a read its gas bound (`PriceReadOutOfGas`, nothing
// recorded).
//
// Each run (every minute: the start of an episode is recorded at most a run
// late, and until it is, the clock already counts the outage from now, so
// nothing falls due inside the gap), per chain with a Diamond:
//
//   1. The guard the Diamond prices through (`getPriceGuard`), the record it
//      pins (`SEQUENCER_RECORD`) and its sequencer feed.
//   2. What the record holds (`state`) and what `record()` would find and
//      change now (the call, simulated). No feed and nothing to change: the
//      network reports no sequencer state and the chain is skipped.
//   3. Send when `record()` would record something new, or when a readable
//      feed's last round was last confirmed REFRESH_SEC ago. The refresh keeps
//      short the time nobody can answer for should the feed start a new phase:
//      the record counts that time, up to the guard's cap, as outage in a
//      late fee.
//   4. Operator alerts (ops bot): while the feed is unreadable, repeated at
//      most every ALERT_REPEAT_SEC; when an episode closes; when a landed
//      record names time it could not read back (`OutageUnreadRecorded`); and
//      when the record has not been confirmed for LAG_ALERT_SEC on a readable
//      feed. The way out of a lasting failure is the guard owner's delayed
//      change of the feed.
//
// Gated by KEEPER_ENABLED + SEQUENCER_RECORD_ENABLED. Ships disarmed.

import { decodeEventLog, type Abi, type Address, type PublicClient, type TransactionReceipt } from 'viem';
import { OracleAdminFacetABI, PriceGuardABI, SequencerOutageRecordABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline } from './batchRead';
import { boundedCall } from './passReader';
import { classify, shortErr } from './callErrors';
import { readCutoffMs } from './runWindow';
import { StepSender } from './stepSender';
import { clearOpsAlert } from './db';
import { sendOpsAlert } from './opsAlert';
import { readClient } from './providers';

export const ABI = [...(SequencerOutageRecordABI as Abi), ...(PriceGuardABI as Abi), ...(OracleAdminFacetABI as Abi)] as Abi;

/** Every minute: an episode's start is recorded at most a run late. */
export const PASS_CADENCE_SEC = 60;
export const MAX_SENDS_PER_RUN = 1;
export const RECEIPT_TIMEOUT_MS = 30_000;
/** How often a lasting unreadable feed is alerted again. */
export const ALERT_REPEAT_SEC = 6 * 60 * 60;
/** How long a quiet feed's last round may go unconfirmed before the pass
 *  records anyway. */
export const REFRESH_SEC = 60 * 60;
/** How long it may go unconfirmed before ops is told: past two refreshes, so
 *  one missed run never raises it. */
export const LAG_ALERT_SEC = 2 * REFRESH_SEC + 15 * 60;

/** `PriceGuardState.SequencerFinding`. */
export const FINDING = { NoFeed: 0, Up: 1, Down: 2, Unreadable: 3 } as const;
export const FINDING_NAMES = ['NoFeed', 'Up', 'Down', 'Unreadable'] as const;

const ZERO = /^0x0{40}$/i;

/** What the record holds, as `state()` returns it (the fields read here). */
export interface RecordState {
  roundId: bigint;
  observedTo: bigint;
  failedAt: bigint;
  recoveredAt: bigint;
}

/** Whether an unreadable episode is open, on whichever feed it began. Pure. */
export function episodeOpen(s: Pick<RecordState, 'failedAt' | 'recoveredAt'>): boolean {
  return s.failedAt !== 0n && s.recoveredAt === 0n;
}

/** What a record now would do to the episode, given what it would find. Pure. */
export function recordAction(finding: number, open: boolean): 'open' | 'close' | 'none' {
  if (finding === FINDING.Unreadable) return open ? 'none' : 'open';
  return open ? 'close' : 'none';
}

const readable = (finding: number): boolean => finding === FINDING.Up || finding === FINDING.Down;

/** Whether to send `record()`: it would record something new, or a readable
 *  feed's last round has gone unconfirmed for REFRESH_SEC. Pure. */
export function recordDue(finding: number, changed: boolean, observedTo: bigint, nowSec: bigint): boolean {
  if (changed) return true;
  return readable(finding) && nowSec - observedTo >= BigInt(REFRESH_SEC);
}

/** Time the record could not read back, as its event states it. */
export interface UnreadGap {
  from: bigint;
  lo: bigint;
  oldestRead: bigint;
  feed: Address;
}

/** The gaps a landed record names in `OutageUnreadRecorded`. Pure. */
export function unreadGaps(receipt: Pick<TransactionReceipt, 'logs'>, record: Address): UnreadGap[] {
  const out: UnreadGap[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== record.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: SequencerOutageRecordABI as Abi, data: log.data, topics: log.topics });
      if (ev.eventName !== 'OutageUnreadRecorded') continue;
      const a = ev.args as unknown as UnreadGap;
      out.push({ from: BigInt(a.from), lo: BigInt(a.lo), oldestRead: BigInt(a.oldestRead), feed: a.feed });
    } catch {
      // another event of the record
    }
  }
  return out;
}

/** One chain's run, as its log line states it. */
export interface SequencerRecordReport {
  chainId: number;
  skipped?: string;
  guard: Address | null;
  record: Address | null;
  feed: Address | null;
  finding: number | null;
  /** The episode's first recorded failure, when one is open (after the run). */
  openSince: bigint | null;
  /** What the run's record does to the episode. */
  action: 'open' | 'close' | 'none';
  /** Whether the run sent a record, and whether it landed. */
  sent: boolean;
  landed: boolean;
  /** Seconds since the feed's last round was confirmed, after the run; null
   *  where the feed is not readable or the figure is not known. */
  lagSec: bigint | null;
  /** Time a landed record could not read back. */
  gaps: UnreadGap[];
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
}

export interface SequencerRecordDeps {
  client: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
}

export async function runSequencerRecord(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'sequencerRecord', 'SEQUENCER_RECORD_ENABLED')) return;
  const sendDeadline = tick.deadlineMs;
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      try {
        const plain = readClient(chain.providers);
        const client = deadlineClient(plain, sendDeadline);
        const report = await recordOnce(chain.id, chain.diamond as Address, {
          client,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
        });
        console.log(describeReport(report));
        await sendAlerts(env, report);
      } catch (err) {
        console.error(`[keeper] sequencerRecord chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}

export interface OpsAlert {
  key: string;
  text: string;
  repeatSec: number;
}

const iso = (t: bigint): string => new Date(Number(t) * 1000).toISOString();

/** The operator alerts a run calls for, and the ones it ends. Pure. */
export function alertsOf(r: SequencerRecordReport): { send: OpsAlert[]; clear: string[] } {
  const send: OpsAlert[] = [];
  const clear: string[] = [];
  if (r.skipped) return { send, clear };
  const unreadableKey = `sequencerUnreadable:${r.chainId}`;
  const behindKey = `outageRecordBehind:${r.chainId}`;
  if (r.finding === FINDING.Unreadable) {
    const since = r.openSince !== null ? ` since ${iso(r.openSince)}` : ' (its start is not recorded yet)';
    send.push({
      key: unreadableKey,
      text:
        `Chain ${r.chainId}: the sequencer feed ${r.feed} on the price guard ${r.guard} cannot be read${since}. ` +
        'No price is vouched for until it reads again, and grace ends inside the outage move to its end (at most the guard\'s cap past its start). ' +
        'If it lasts, the way out is the guard owner\'s delayed change of the sequencer feed.',
      repeatSec: ALERT_REPEAT_SEC,
    });
  } else if (r.action === 'close' && r.landed) {
    clear.push(unreadableKey);
    send.push({
      key: `sequencerRecovered:${r.chainId}`,
      text: `Chain ${r.chainId}: the sequencer's state is read again (feed ${r.feed}); the unreadable episode is closed and its recovery grace has started.`,
      repeatSec: 0,
    });
  }
  for (const g of r.gaps) {
    const left = g.lo > g.from ? ` (the ${g.lo - g.from}s before that were left out by the cap)` : '';
    send.push({
      key: `outageRecordUnread:${r.chainId}:${g.from}:${g.oldestRead}`,
      text:
        `Chain ${r.chainId}: the sequencer feed ${g.feed} could not be read back from ${iso(g.from)} to ${iso(g.oldestRead)}. ` +
        `The outage record counts that time from ${iso(g.lo)}${left}: late fees leave it out, and no end of grace moves for it.`,
      repeatSec: 0,
    });
  }
  if (r.lagSec !== null && r.lagSec > BigInt(LAG_ALERT_SEC)) {
    const why = r.sent
      ? `The keeper's record did not land this run${r.stopped ? ` (${r.stopped})` : ''}${r.refused.size > 0 ? `; refused: ${[...r.refused.values()].join(', ')}` : ''}.`
      : 'The keeper sent no record this run.';
    send.push({
      key: behindKey,
      text:
        `Chain ${r.chainId}: the sequencer outage record ${r.record} last confirmed the feed ${r.feed} ${r.lagSec}s ago. ${why} ` +
        'Loans still count the feed\'s own rounds after that; a feed that starts a new phase now leaves that time unread.',
      repeatSec: ALERT_REPEAT_SEC,
    });
  } else if (r.lagSec !== null) {
    clear.push(behindKey);
  }
  return { send, clear };
}

async function sendAlerts(env: Env, r: SequencerRecordReport): Promise<void> {
  const { send, clear } = alertsOf(r);
  for (const key of clear) await clearOpsAlert(env.KEEPER_DB, key).catch(() => undefined);
  for (const a of send) await sendOpsAlert(env, a.key, a.text, a.repeatSec, undefined, r.chainId);
}

/** The run's one line for a chain. */
export function describeReport(r: SequencerRecordReport): string {
  const head = `[keeper] sequencerRecord chain=${r.chainId}`;
  const unread = r.unread.size > 0 ? ` unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}` : '';
  if (r.skipped) return `${head}: not worked this run: ${r.skipped}${unread}`;
  const parts = [
    head,
    `guard=${r.guard}`,
    `record=${r.record}`,
    `feed=${r.feed}`,
    `finding=${r.finding === null ? 'unknown' : (FINDING_NAMES[r.finding] ?? `finding ${r.finding}`)}`,
    ...(r.openSince !== null ? [`episode-open-since=${r.openSince}`] : []),
    `episode=${r.action}`,
    `sent=${r.sent ? (r.landed ? 'landed' : 'not landed') : 'not needed'}`,
    ...(r.gaps.length > 0 ? [`unread-time=${r.gaps.map((g) => `${g.from}-${g.oldestRead}(counted from ${g.lo})`).join(',')}`] : []),
    ...(r.lagSec !== null ? [`confirmed=${r.lagSec}s ago`] : []),
    ...(r.refused.size > 0 ? [`refused=${[...r.refused].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(unread ? [unread.trim()] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ];
  return parts.join(' ');
}

/** One chain's run. Exported for tests. */
export async function recordOnce(chainId: number, diamond: Address, deps: SequencerRecordDeps): Promise<SequencerRecordReport> {
  const sender = new StepSender(
    {
      pass: 'sequencerRecord',
      abi: ABI,
      maxSends: MAX_SENDS_PER_RUN,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: new Set<string>(),
      pausedRefusal: 'EnforcedPause',
      describe: () => 'the sequencer outage record',
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: SequencerRecordReport = {
    chainId,
    guard: null,
    record: null,
    feed: null,
    finding: null,
    openSince: null,
    action: 'none',
    sent: false,
    landed: false,
    lagSec: null,
    gaps: [],
    refused: sender.refused,
    unread: sender.unread,
    stopped: null,
  };
  const cutoff = readCutoffMs(deps.sendDeadline);
  const late = 'the run deadline passed during its reads';
  const read = <T>(what: string, address: Address, functionName: string): Promise<T> =>
    boundedCall(cutoff, what, () => deps.client.readContract({ address, abi: ABI, functionName }) as Promise<T>);

  let served: number;
  try {
    served = await boundedCall(cutoff, 'the chain id', () => deps.client.getChainId());
  } catch (err) {
    return { ...report, skipped: err instanceof PastRunDeadline ? late : `the RPC's chain id could not be read (${shortErr(err)})` };
  }
  if (served !== chainId) return { ...report, skipped: `the RPC configured for chain ${chainId} serves chain ${served}` };

  let record: Address;
  let held: RecordState;
  let finding: number;
  let changed: boolean;
  let nowSec: bigint;
  try {
    const guard = await read<Address>('the price guard', diamond, 'getPriceGuard');
    if (ZERO.test(guard)) return { ...report, skipped: 'the Diamond names no price guard' };
    report.guard = guard;
    record = await read<Address>('the outage record', guard, 'SEQUENCER_RECORD');
    report.record = record;
    const feed = await read<Address>('the sequencer feed', guard, 'sequencerFeed');
    report.feed = feed;
    held = await read<RecordState>('what the record holds', record, 'state');
    const sim = await read<readonly [number | bigint, boolean]>('what a record would find', record, 'record');
    finding = Number(sim[0]);
    changed = sim[1];
    if (ZERO.test(feed) && !changed) {
      return { ...report, skipped: 'the network reports no sequencer state (the guard has no sequencer feed)' };
    }
    const block = await boundedCall(cutoff, 'the latest block', () => deps.client.getBlock());
    nowSec = BigInt(block.timestamp);
  } catch (err) {
    if (err instanceof PastRunDeadline) return { ...report, skipped: late };
    const c = classify(err);
    return {
      ...report,
      skipped:
        'refused' in c
          ? `the outage record refuses its reads (${c.refused})`
          : `the sequencer state could not be read (${c.unread})`,
    };
  }
  report.finding = finding;
  const open = episodeOpen(held);
  if (open) report.openSince = BigInt(held.failedAt);
  report.action = recordAction(finding, open);
  if (recordDue(finding, changed, BigInt(held.observedTo), nowSec)) {
    report.sent = true;
    const res = await sender.call('record', String(chainId), 'record', [], 0n, undefined, record);
    report.landed = res === 'landed';
    report.stopped = sender.stopped ? sender.stopReason : null;
    if (report.landed) {
      if (sender.receipt) report.gaps = unreadGaps(sender.receipt, record);
      const after = await read<RecordState>('what the record holds', record, 'state').catch(() => null);
      if (after === null) {
        // The record landed; only its figures are unknown this run.
        report.openSince = null;
        return report;
      }
      held = after;
      report.openSince = episodeOpen(held) ? BigInt(held.failedAt) : null;
    }
  }
  if (readable(finding)) {
    const at = BigInt(held.observedTo);
    report.lagSec = nowSec > at ? nowSec - at : 0n;
  }
  return report;
}
