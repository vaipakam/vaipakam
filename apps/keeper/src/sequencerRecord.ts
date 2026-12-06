// apps/keeper/src/sequencerRecord.ts
//
// #4003 — the SEQUENCER RECORD pass: the keeper's backing for the price
// guard's `recordSequencerState()`.
//
// On a network that reports its sequencer's state (the guard has a
// `SequencerFeed`), a feed that cannot be read at its full gas bound vouches
// for no price, and the loan clock counts it as an outage of unknown length.
// The guard is read-only on its read paths, so how long that outage lasted
// is known only from a record: `recordSequencerState()` opens an episode at
// the first failed read it sees and closes it at the first good read after.
// The loan clock then moves an end of grace that falls inside the episode
// (through the recovery grace after the recorded good read) to the window's
// end, never past the first failure plus the guard's `sequencerUnknownCap`
// (7 days by default). The default and the liquidations record the recovery
// themselves when they run on a good read; this pass makes sure both ends are
// recorded even when no such step runs.
//
// The caller chooses nothing: the guard reads the feed itself, refuses a
// caller that cannot hand the read its bound (`PriceReadOutOfGas`, nothing
// recorded), and records only when the state calls for it. An unneeded call
// changes nothing and costs gas, so the pass sends only when the simulated
// record would open or close an episode.
//
// Each run (every minute: the start of an episode is recorded at most a run
// late, and until it is, the clock already counts the outage from now, so
// nothing falls due inside the gap), per chain with a Diamond:
//
//   1. The guard the Diamond prices through (`getPriceGuard`) and its
//      sequencer feed. No feed: the network reports no sequencer state and
//      the chain is skipped.
//   2. The episode on record and what a record would find now (the call,
//      simulated): Up, Down or Unreadable.
//   3. Send when the record would open an episode (Unreadable, none open for
//      this feed) or close one (open, and the feed reads again).
//   4. An operator alert (ops bot) while the feed is unreadable, repeated at
//      most every ALERT_REPEAT_SEC; one when an episode closes. The way out
//      of a lasting failure is the guard owner's delayed change of the feed.
//
// Gated by KEEPER_ENABLED + SEQUENCER_RECORD_ENABLED. Ships disarmed.

import { createPublicClient, http, type Abi, type Address, type PublicClient } from 'viem';
import { OracleAdminFacetABI, PriceGuardABI } from '@vaipakam/contracts/abis';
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

export const ABI = [...(PriceGuardABI as Abi), ...(OracleAdminFacetABI as Abi)] as Abi;

/** Every minute: an episode's start is recorded at most a run late. */
export const PASS_CADENCE_SEC = 60;
export const MAX_SENDS_PER_RUN = 1;
export const RECEIPT_TIMEOUT_MS = 30_000;
/** How often a lasting unreadable feed is alerted again. */
export const ALERT_REPEAT_SEC = 6 * 60 * 60;

/** `PriceGuardState.SequencerFinding`. */
export const FINDING = { NoFeed: 0, Up: 1, Down: 2, Unreadable: 3 } as const;
export const FINDING_NAMES = ['NoFeed', 'Up', 'Down', 'Unreadable'] as const;

const ZERO = /^0x0{40}$/i;

/** The episode on record, as `sequencerEpisode()` returns it. */
export interface Episode {
  feed: Address;
  failedAt: bigint;
  recoveredAt: bigint;
}

/** Whether `e` is an open episode for `feed`. Pure. */
export function episodeOpen(e: Episode, feed: Address): boolean {
  return e.feed.toLowerCase() === feed.toLowerCase() && e.failedAt !== 0n && e.recoveredAt === 0n;
}

/** What a record now would do, given what it would find. Pure. */
export function recordAction(finding: number, open: boolean): 'open' | 'close' | 'none' {
  if (finding === FINDING.Unreadable) return open ? 'none' : 'open';
  if (finding === FINDING.NoFeed) return 'none';
  return open ? 'close' : 'none';
}

/** One chain's run, as its log line states it. */
export interface SequencerRecordReport {
  chainId: number;
  skipped?: string;
  guard: Address | null;
  feed: Address | null;
  finding: number | null;
  /** The episode's first recorded failure, when one is open (after the run). */
  openSince: bigint | null;
  action: 'open' | 'close' | 'none';
  /** Whether the run's record landed. */
  landed: boolean;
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
        const plain = createPublicClient({ transport: http(chain.rpc) }) as PublicClient;
        const client = deadlineClient(plain, sendDeadline);
        const report = await recordOnce(chain.id, chain.diamond as Address, {
          client,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
        });
        console.log(describeReport(report));
        await alertFor(env, report);
      } catch (err) {
        console.error(`[keeper] sequencerRecord chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}

/** The operator alert a run calls for: one while the feed is unreadable
 *  (repeated at most every ALERT_REPEAT_SEC), one when an episode closes. */
export function alertText(r: SequencerRecordReport): { key: string; text: string; clear?: string } | null {
  const key = `sequencerUnreadable:${r.chainId}`;
  if (r.finding === FINDING.Unreadable) {
    const since = r.openSince !== null ? ` since ${new Date(Number(r.openSince) * 1000).toISOString()}` : ' (its start is not recorded yet)';
    return {
      key,
      text:
        `Chain ${r.chainId}: the sequencer feed ${r.feed} on the price guard ${r.guard} cannot be read${since}. ` +
        'No price is vouched for until it reads again, and grace ends inside the outage move to its end (at most the guard\'s cap past its start). ' +
        'If it lasts, the way out is the guard owner\'s delayed change of the sequencer feed.',
    };
  }
  if (r.action === 'close' && r.landed) {
    return {
      key: `sequencerRecovered:${r.chainId}`,
      text: `Chain ${r.chainId}: the sequencer feed ${r.feed} reads again; the unreadable episode is closed and its recovery grace has started.`,
      clear: key,
    };
  }
  return null;
}

async function alertFor(env: Env, r: SequencerRecordReport): Promise<void> {
  const a = alertText(r);
  if (a === null) return;
  if (a.clear) await clearOpsAlert(env.KEEPER_DB, a.clear).catch(() => undefined);
  await sendOpsAlert(env, a.key, a.text, a.clear ? 0 : ALERT_REPEAT_SEC, undefined, r.chainId);
}

/** The run's one line for a chain. */
export function describeReport(r: SequencerRecordReport): string {
  const head = `[keeper] sequencerRecord chain=${r.chainId}`;
  const unread = r.unread.size > 0 ? ` unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}` : '';
  if (r.skipped) return `${head}: not worked this run: ${r.skipped}${unread}`;
  const parts = [
    head,
    `guard=${r.guard}`,
    `feed=${r.feed}`,
    `finding=${r.finding === null ? 'unknown' : (FINDING_NAMES[r.finding] ?? `finding ${r.finding}`)}`,
    ...(r.openSince !== null ? [`episode-open-since=${r.openSince}`] : []),
    `action=${r.action}${r.action !== 'none' ? (r.landed ? '(landed)' : '(not landed)') : ''}`,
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
      describe: () => 'the sequencer state',
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: SequencerRecordReport = {
    chainId,
    guard: null,
    feed: null,
    finding: null,
    openSince: null,
    action: 'none',
    landed: false,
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

  let guard: Address;
  let feed: Address;
  let episode: Episode;
  let finding: number;
  try {
    guard = await read<Address>('the price guard', diamond, 'getPriceGuard');
    if (ZERO.test(guard)) return { ...report, skipped: 'the Diamond names no price guard' };
    report.guard = guard;
    feed = await read<Address>('the sequencer feed', guard, 'sequencerFeed');
    if (ZERO.test(feed)) return { ...report, skipped: 'the network reports no sequencer state (the guard has no sequencer feed)' };
    report.feed = feed;
    const e = await read<readonly [Address, bigint, bigint]>('the episode on record', guard, 'sequencerEpisode');
    episode = { feed: e[0], failedAt: BigInt(e[1]), recoveredAt: BigInt(e[2]) };
    finding = Number(await read<number | bigint>('what a record would find', guard, 'recordSequencerState'));
  } catch (err) {
    if (err instanceof PastRunDeadline) return { ...report, skipped: late };
    const c = classify(err);
    return {
      ...report,
      skipped:
        'refused' in c
          ? `the guard refuses the sequencer reads (${c.refused}), so it predates #4003's record`
          : `the sequencer state could not be read (${c.unread})`,
    };
  }
  report.finding = finding;
  const open = episodeOpen(episode, feed);
  if (open) report.openSince = episode.failedAt;
  report.action = recordAction(finding, open);
  if (report.action === 'none') return report;

  const res = await sender.call('record', String(chainId), 'recordSequencerState', [], 0n, undefined, guard);
  report.landed = res === 'landed';
  if (report.landed && report.action === 'open') {
    const block = sender.receipt?.blockNumber;
    const b = block !== undefined ? await deps.client.getBlock({ blockNumber: block }).catch(() => null) : null;
    report.openSince = b ? BigInt(b.timestamp) : null;
  }
  if (report.landed && report.action === 'close') report.openSince = null;
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}
