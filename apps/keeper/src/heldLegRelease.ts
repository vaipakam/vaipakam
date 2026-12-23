// apps/keeper/src/heldLegRelease.ts
//
// #3396 — the HELD LEG RELEASE pass: the keeper's backing for
// `SettlementLegFacet.releaseParkedHeldLeg(loanId, payer)`.
//
// When a payment on an OPEN loan (a partial repayment, periodic interest, a
// periodic forced sale, a partial liquidation, a swap to repay, ...) owes the
// lender side an amount the token refuses to deliver, the step still
// completes: the amount stays in the payer's own vault under a lien for the
// lender side, recorded as a parked held leg keyed by the loan and the payer
// (`HeldLegParked`). `releaseParkedHeldLeg` later moves that record into the
// stored lender's vault, where it joins the held store for the lender
// position holder's claim, exactly as a delivered payment would have. Anyone
// may call it: the destination is fixed and the call only completes a payment
// already made. Until someone does, the lender side's terminal claim waits
// (`HeldLenderLegsParked`), so the release is a permissionless step that
// needs a keeper (`contracts/permissionless-steps.json`).
//
// The Diamond keeps no list of open records, so they are found from its own
// events. Each run reads the Diamond's `HeldLegParked` logs from where the
// last run stopped up to the chain's FINALIZED block, a bounded number of
// ranges per run, and queues each (loan, payer) they name in the keeper's
// open-work queue (kind `held_leg`, keyed by the active Diamond). Queue first,
// cursor second, so a failure between the two reads the range again and
// re-queuing is a no-op.
//
// A queued record is only a nomination: every decision is an on-chain read
// (`getParkedHeldLeg`). A record is retired from the queue only when it is
// gone at the head AND at the finalized block, so a record that a reorg brings
// back is never dropped. An open record is simulated on the current state and
// sent only when the simulation succeeds: while the token still refuses the
// payee, the simulation reverts with the token's own error, nothing is sent,
// and the record stays queued for the next run. A record another caller
// released first (`NoParkedHeldLeg`) is a race, not a fault. A paused protocol
// (`EnforcedPause`) stops the run.
//
// The pass moves no value of the keeper's and earns nothing: it pays the gas
// of a release the lender side is owed. It names no amount beyond what the
// receipt's `HeldLegReleased` states.
//
// Per chain, per run (hourly, in positionUpkeep's slot at :36, after its
// steps and the fallback-end pass: every minute of the hour already carries a
// staggered pass): the chain check, discovery, the queued records least
// recently checked first, then up to MAX_RELEASES_PER_RUN releases.
//
// Gated by KEEPER_ENABLED + HELD_LEG_RELEASE_ENABLED. Ships disarmed.

import { decodeEventLog, parseAbiItem, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { SettlementLegFacetABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env, KeeperD1 } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline, settledGroupedRead } from './batchRead';
import { boundedCall } from './passReader';
import { shortErr } from './callErrors';
import { deploymentFloor, enqueueWork, finishWork, getWorkCursor, listOpenWorkPage, putWorkCursor, touchOpenWork, type WorkItem } from './db';
import { priorStageCutoffMs, readCutoffMs, runIndex } from './runWindow';
import { StepSender } from './stepSender';
import { readClient } from './providers';

export const ABI = SettlementLegFacetABI as Abi;

/** The pass's cadence, in seconds (it runs in positionUpkeep's hourly slot).
 *  A parked record waits on the token, not on a deadline: the step it
 *  completes has already happened, and the lender side's claim simply waits
 *  for it, so an hour is not material. */
export const PASS_CADENCE_SEC = 60 * 60;

/** Releases per chain per run. */
export const MAX_RELEASES_PER_RUN = 8;
export const RECEIPT_TIMEOUT_MS = 30_000;

/** Blocks one log read covers (the indexer's own range, which public RPCs accept). */
export const LOG_RANGE = 5_000n;
/** Log reads per chain per run: enough to keep up with a 0.25 s chain hourly
 *  and to catch up a backlog over a few runs. */
export const LOG_RANGES_PER_RUN = 20;
/** Queued records checked per chain per run, least recently checked first. */
export const RECORDS_PER_RUN = 200;
const READ_CHUNK = 100;

export const WORK_KIND = 'held_leg' as const;
const STEP = 'release';

/** The event that names a record to release. */
export const PARKED_EVENT = parseAbiItem(
  'event HeldLegParked(uint256 indexed loanId, address indexed payer, address asset, uint256 amount, uint256 total)',
);

/** Another caller released the record first: skipped, not refused. */
export const RACES: ReadonlySet<string> = new Set(['NoParkedHeldLeg']);
const PAUSED_REFUSAL = 'EnforcedPause';

/** The pass's open-work queue on one chain and Diamond. Injected so a run is testable. */
export interface HeldLegQueue {
  /** The first block not yet read for parked records (0 when none is recorded). */
  cursor(): Promise<number>;
  setCursor(next: number): Promise<void>;
  enqueue(items: readonly WorkItem<Record<string, never>>[]): Promise<void>;
  open(limit: number): Promise<string[]>;
  touch(items: readonly string[]): Promise<void>;
  finish(items: readonly string[]): Promise<void>;
}

export function d1HeldLegQueue(db: KeeperD1, chainId: number, diamond: string): HeldLegQueue {
  return {
    cursor: () => getWorkCursor(db, chainId, diamond, WORK_KIND),
    setCursor: (next) => putWorkCursor(db, chainId, diamond, WORK_KIND, next),
    enqueue: (items) => enqueueWork(db, chainId, diamond, WORK_KIND, items),
    open: async (limit) => (await listOpenWorkPage<Record<string, never>>(db, chainId, diamond, WORK_KIND, limit)).items.map((i) => i.item),
    touch: (items) => touchOpenWork(db, chainId, diamond, WORK_KIND, items),
    finish: (items) => finishWork(db, chainId, diamond, WORK_KIND, items),
  };
}

/** What one chain's run reads and signs with. */
export interface HeldLegDeps {
  /** Deadline-bound client: single reads, logs and simulations. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the deadline themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  visit: number;
  queue: HeldLegQueue;
  /** The block discovery starts from when no cursor is recorded (the Diamond's deploy block). */
  floor: number;
}

export interface HeldLegReport {
  chainId: number;
  skipped?: string;
  /** Discovery: blocks read this run (inclusive), records queued, and whether it reached the finalized block. */
  discovery: { from: number; to: number; queued: number; caughtUp: boolean } | null;
  /** Queued records checked this run, how many were open, and how many were retired (gone). */
  checked: number;
  open: number;
  retired: number;
  released: string[];
  landedUnread: string[];
  gone: string[];
  deferred: number;
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
}

export async function runHeldLegRelease(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'heldLegRelease', 'HELD_LEG_RELEASE_ENABLED')) return;
  const sendDeadline = tick.deadlineMs;
  const visit = runIndex(tick, PASS_CADENCE_SEC * 1000);
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      try {
        const plain = readClient(chain.providers);
        const client = deadlineClient(plain, sendDeadline);
        const diamond = chain.diamond as Address;
        const report = await heldLegReleaseOnce(chain.id, diamond, {
          client,
          readClient: plain,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          visit,
          queue: d1HeldLegQueue(env.KEEPER_DB, chain.id, diamond),
          floor: deploymentFloor(chain.id),
        });
        console.log(describeReport(report));
      } catch (err) {
        console.error(`[keeper] heldLegRelease chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}

/** The run's one line for a chain. */
export function describeReport(r: HeldLegReport): string {
  if (r.skipped) return `[keeper] heldLegRelease chain=${r.chainId}: not worked this run: ${r.skipped}`;
  const d = r.discovery;
  return [
    `[keeper] heldLegRelease chain=${r.chainId}`,
    ...(d ? [`parked=blocks ${d.from}..${d.to} queued ${d.queued}${d.caughtUp ? '' : ' (more next run)'}`] : []),
    `records=${r.checked} checked, ${r.open} open, ${r.retired} retired`,
    `released=${r.released.join(',') || 'none'}`,
    ...(r.landedUnread.length > 0 ? [`landed-event-unread=${r.landedUnread.join(',')}`] : []),
    ...(r.gone.length > 0 ? [`already-released=${r.gone.join(',')}`] : []),
    ...(r.deferred > 0 ? [`deferred=${r.deferred} (taken on later runs)`] : []),
    ...(r.refused.size > 0 ? [`still-refused=${[...r.refused].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.unread.size > 0 ? [`unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ].join(' ');
}

const ZERO = '0x0000000000000000000000000000000000000000';

/** A queue item for (loan, payer). Pure. */
export function recordKey(loanId: bigint, payer: string): string {
  return `${loanId}:${payer.toLowerCase()}`;
}

/** The loan and payer a queue item names, or null for a malformed item. Pure. */
export function parseRecordKey(item: string): { loanId: bigint; payer: Address } | null {
  const m = /^(\d+):(0x[0-9a-f]{40})$/.exec(item);
  return m ? { loanId: BigInt(m[1]!), payer: m[2] as Address } : null;
}

/** Whether a `getParkedHeldLeg` result shows an open record (a zero `payer` means none). Pure. */
export function recordOpen(result: unknown): boolean {
  const leg = (result as readonly [{ payer?: string } | readonly unknown[], bigint])[0];
  const payer = Array.isArray(leg) ? (leg[0] as string | undefined) : (leg as { payer?: string }).payer;
  return typeof payer === 'string' && payer.toLowerCase() !== ZERO;
}

/** One chain's run. Exported for tests. */
export async function heldLegReleaseOnce(chainId: number, diamond: Address, deps: HeldLegDeps): Promise<HeldLegReport> {
  const report: HeldLegReport = {
    chainId,
    discovery: null,
    checked: 0,
    open: 0,
    retired: 0,
    released: [],
    landedUnread: [],
    gone: [],
    deferred: 0,
    refused: new Map(),
    unread: new Map(),
    stopped: null,
  };
  const readCutoff = readCutoffMs(deps.sendDeadline);
  const discoveryCutoff = priorStageCutoffMs(readCutoff);

  try {
    const served = await boundedCall(discoveryCutoff, 'the chain id', () => deps.client.getChainId());
    if (served !== chainId) return { ...report, skipped: `the RPC configured for chain ${chainId} serves chain ${served}` };
  } catch (err) {
    if (err instanceof PastRunDeadline) return { ...report, skipped: 'the run deadline passed during its first reads' };
    return { ...report, skipped: `the chain id could not be read (${shortErr(err)})` };
  }

  const sender = new StepSender(
    {
      pass: 'heldLegRelease',
      abi: ABI,
      maxSends: MAX_RELEASES_PER_RUN,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: RACES,
      pausedRefusal: PAUSED_REFUSAL,
      describe: (s) => `the record ${String(s)}`,
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  report.refused = sender.refused;
  report.unread = sender.unread;

  // 1. Discovery, up to the finalized block.
  try {
    report.discovery = await discover(diamond, deps, discoveryCutoff);
  } catch (err) {
    sender.noteUnread('parked', err instanceof PastRunDeadline ? 'the run deadline passed during the parked-record logs' : `the parked-record logs (${shortErr(err)})`);
  }

  // 2. The records, at the head (what is open) and at the finalized block (what may be retired).
  let head: bigint;
  let finalized: bigint | null;
  try {
    const b = await boundedCall(readCutoff, 'the head block', () => deps.client.getBlock({ blockTag: 'latest' }));
    head = b.number as bigint;
    finalized = await boundedCall(readCutoff, 'the finalized block', () => deps.client.getBlock({ blockTag: 'finalized' })).then(
      (f) => f.number as bigint,
      (err: unknown) => {
        if (err instanceof PastRunDeadline) throw err;
        return null;
      },
    );
  } catch (err) {
    sender.noteUnread('state', err instanceof PastRunDeadline ? 'the run deadline passed before the state reads' : `the head block (${shortErr(err)})`);
    return report;
  }

  const open: string[] = [];
  try {
    const items = await deps.queue.open(RECORDS_PER_RUN);
    report.checked = items.length;
    const parsed = new Map<string, { loanId: bigint; payer: Address }>();
    const malformed: string[] = [];
    for (const it of items) {
      const p = parseRecordKey(it);
      if (p === null) malformed.push(it);
      else parsed.set(it, p);
    }
    if (malformed.length > 0) await deps.queue.finish(malformed);
    const keys = [...parsed.keys()];
    if (keys.length > 0) {
      const recordCall = (k: string) => {
        const p = parsed.get(k)!;
        return [{ address: diamond, abi: ABI, functionName: 'getParkedHeldLeg', args: [p.loanId, p.payer] }];
      };
      const atHead = await settledGroupedRead(deps.readClient, keys, READ_CHUNK, recordCall, 'heldLegRelease records', readCutoff, deps.visit, head);
      const gone: string[] = [];
      let unread = 0;
      for (const k of keys) {
        const [r] = atHead.get(k) ?? [];
        if (r?.status !== 'success') {
          unread += 1;
          continue;
        }
        if (recordOpen(r.result)) open.push(k);
        else gone.push(k);
      }
      if (unread > 0) sender.noteUnread('records', `${unread} queued record(s)`);
      const retired = new Set<string>();
      // Retired only when the finalized block also shows the record gone.
      if (gone.length > 0 && finalized !== null) {
        const atFinal = await settledGroupedRead(deps.readClient, gone, READ_CHUNK, recordCall, 'heldLegRelease finalized', readCutoff, deps.visit, finalized);
        const retire = gone.filter((k) => {
          const [r] = atFinal.get(k) ?? [];
          return r?.status === 'success' && !recordOpen(r.result);
        });
        await deps.queue.finish(retire);
        report.retired = retire.length;
        for (const k of retire) retired.add(k);
      }
      // The open records this run has no send left for keep their place, so
      // they come first next run and a record the token keeps refusing never
      // holds back another.
      const over = new Set(open.slice(MAX_RELEASES_PER_RUN));
      await deps.queue.touch(keys.filter((k) => !retired.has(k) && !over.has(k)));
    }
  } catch (err) {
    sender.noteUnread('records', err instanceof PastRunDeadline ? 'the run deadline passed during the record reads' : `the queued records (${shortErr(err)})`);
  }
  report.open = open.length;

  // 3. The contract decides: a record the token still refuses fails its simulation.
  const picked = open.slice(0, MAX_RELEASES_PER_RUN);
  report.deferred = open.length - picked.length;
  for (const k of picked) {
    if (sender.stopped) break;
    const p = parseRecordKey(k)!;
    // eslint-disable-next-line no-await-in-loop
    const res = await sender.call(STEP, k, 'releaseParkedHeldLeg', [p.loanId, p.payer]);
    if (res === 'landed') {
      const ev = releasedEvent(diamond, p.loanId, p.payer, sender.receipt?.logs ?? []);
      if (ev === null) report.landedUnread.push(k);
      else report.released.push(ev);
    } else if (res === 'skipped' && sender.refusal !== null && RACES.has(sender.refusal.name)) {
      report.gone.push(k);
    }
  }
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}

/** Discovery: the Diamond's `HeldLegParked` logs from the cursor to the
 *  finalized block, at most {@link LOG_RANGES_PER_RUN} ranges, queued before the cursor moves. */
async function discover(diamond: Address, deps: HeldLegDeps, cutoff: number): Promise<HeldLegReport['discovery']> {
  const fin = await boundedCall(cutoff, 'the finalized block', () => deps.client.getBlock({ blockTag: 'finalized' }));
  const through = fin.number as bigint;
  const start = BigInt(Math.max(deps.floor, await deps.queue.cursor()));
  let from = start;
  let queued = 0;
  for (let i = 0; i < LOG_RANGES_PER_RUN && from <= through; i++) {
    const to = from + LOG_RANGE - 1n > through ? through : from + LOG_RANGE - 1n;
    const lo = from;
    // eslint-disable-next-line no-await-in-loop
    const logs = await boundedCall(cutoff, 'the parked-record logs', () =>
      deps.client.getLogs({ address: diamond, event: PARKED_EVENT, fromBlock: lo, toBlock: to }),
    );
    const items = parkedRecords(logs as readonly { args: { loanId?: bigint; payer?: Address }; blockNumber: bigint | null }[]);
    // eslint-disable-next-line no-await-in-loop
    await deps.queue.enqueue(items);
    // eslint-disable-next-line no-await-in-loop
    await deps.queue.setCursor(Number(to + 1n));
    queued += items.length;
    from = to + 1n;
  }
  return { from: Number(start), to: Number(from - 1n), queued, caughtUp: from > through };
}

/** The (loan, payer) records a page of `HeldLegParked` logs names, once each. Pure. */
export function parkedRecords(
  logs: readonly { args: { loanId?: bigint; payer?: Address }; blockNumber: bigint | null }[],
): WorkItem<Record<string, never>>[] {
  const out = new Map<string, WorkItem<Record<string, never>>>();
  for (const l of logs) {
    const { loanId, payer } = l.args;
    if (loanId === undefined || !payer) continue;
    const k = recordKey(loanId, payer);
    if (!out.has(k)) out.set(k, { item: k, block: Number(l.blockNumber ?? 0n), payload: {} });
  }
  return [...out.values()];
}

/** What a landed release moved, from its receipt's own `HeldLegReleased`;
 *  null when the receipt does not carry it. */
export function releasedEvent(
  diamond: Address,
  loanId: bigint,
  payer: Address,
  logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[],
): string | null {
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    let ev;
    try {
      ev = decodeEventLog({ abi: ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    } catch {
      continue;
    }
    if ((ev.eventName as string | undefined) !== 'HeldLegReleased') continue;
    const a = ev.args as unknown as { loanId: bigint; payer: Address; arrived: bigint };
    if (a.loanId === loanId && a.payer.toLowerCase() === payer.toLowerCase()) {
      return `${recordKey(loanId, payer)} arrived ${a.arrived}`;
    }
  }
  return null;
}
