// apps/keeper/src/parkedRelease.ts
//
// #3396 — the PARKED RELEASE pass: the keeper's backing for the three steps
// that move a payment a token refused, once the token allows it again.
//
// When a token refuses a payment inside a larger step (a repayment, a sale, a
// close-out), that step still completes: the amount stays in a vault, reserved
// for whoever it is owed to, as a record of its own. Three kinds exist:
//
//   held     — a lender payment on an open loan, in the payer's vault
//              (`HeldLegParked`, `SettlementLegFacet.releaseParkedHeldLeg`);
//   seller   — a past lender's share, in the vault it came from, which may be
//              the loan's other side's (`SellerInterestParked`,
//              `SellerClaimFacet.releaseParkedSellerShare`);
//   treasury — a treasury share, in the payer's vault (`TreasuryShareParked`,
//              `TreasuryParkFacet.releaseParkedTreasury`).
//
// Anyone may call each release: the destination and the amount are the
// record's, and the call only completes a payment already made. Until someone
// does, the money waits, so each is a permissionless step that needs a keeper
// (`contracts/permissionless-steps.json`). One pass runs all three, because
// they differ only in the names in {@link PARKED_KINDS}.
//
// The Diamond keeps no list of open records, so they are found from its own
// events. Each run reads the three events from where the last run stopped up
// to the chain's FINALIZED block, a bounded number of ranges per run, and
// queues each record they name in the keeper's open-work queue (kind
// `parked_payment`, keyed by the active Diamond). Queue first, cursor second,
// so a failure between the two reads the range again and re-queuing is a no-op.
//
// A queued record is only a nomination: every decision is an on-chain read of
// that record. A record is retired from the queue only when it is gone at the
// head AND at the finalized block, so a record that a reorg brings back is
// never dropped. An open record is simulated on the current state and sent only
// when the simulation succeeds. While the token still refuses, the simulation
// reverts, nothing is sent, and the record waits longer before each next try:
// one hour, then twice as long each time, up to a day ({@link retryWaitSec}). A
// record another caller released first is a race, not a fault, and a paused
// protocol (`EnforcedPause`) stops the run without lengthening any wait.
//
// The pass moves no value of the keeper's and earns nothing: it pays the gas.
// It names no amount beyond what the receipt's own event states.
//
// Per chain, per run (hourly, in positionUpkeep's slot at :36, after its
// steps and the fallback-end pass: every minute of the hour already carries a
// staggered pass): the chain check, discovery, the queued records least
// recently checked first, then up to MAX_RELEASES_PER_RUN releases.
//
// Gated by KEEPER_ENABLED + PARKED_RELEASE_ENABLED. Ships disarmed.

import { decodeEventLog, keccak256, parseAbiItem, stringToHex, type Abi, type AbiEvent, type Address, type Hex, type PublicClient } from 'viem';
import { SellerClaimFacetABI, SettlementLegFacetABI, TreasuryParkFacetABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env, KeeperD1 } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline, settledGroupedRead } from './batchRead';
import { boundedCall } from './passReader';
import { shortErr } from './callErrors';
import { deploymentFloor, enqueueWork, finishWork, getWorkCursor, listOpenWorkPage, putWork, putWorkCursor, touchOpenWork, type WorkItem } from './db';
import { priorStageCutoffMs, readCutoffMs, runIndex } from './runWindow';
import { StepSender } from './stepSender';
import { readClient } from './providers';

export const ABI = [...SettlementLegFacetABI, ...SellerClaimFacetABI, ...TreasuryParkFacetABI] as Abi;

/** The pass's cadence, in seconds (it runs in positionUpkeep's hourly slot).
 *  A parked record waits on the token, not on a deadline: the step it
 *  completes has already happened and the money is reserved, so an hour is not
 *  material. */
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

const ZERO = '0x0000000000000000000000000000000000000000';

export const WORK_KIND = 'parked_payment' as const;

/** The first wait after a refusal, and the longest one, in seconds. */
export const FIRST_WAIT_SEC = PASS_CADENCE_SEC;
export const LONGEST_WAIT_SEC = 24 * 60 * 60;

/** How often a record's release was refused, and the earliest time (unix
 *  seconds) of its next try. A record just found has neither. */
export interface RetryState {
  tries?: number;
  notBefore?: number;
}

/** The wait after the `tries`-th refusal in a row: an hour, doubling, up to a day. Pure. */
export function retryWaitSec(tries: number): number {
  return Math.min(LONGEST_WAIT_SEC, FIRST_WAIT_SEC * 2 ** Math.min(Math.max(tries, 1) - 1, 10));
}

type Args = Readonly<Record<string, unknown>>;

/** One kind of parked payment: the names its facet gives the same four things. */
export interface ParkedKind {
  /** The event that names a record. */
  readonly parked: AbiEvent;
  /** The event a landed release emits, and which of its values says what arrived. */
  readonly released: string;
  readonly arrived: string;
  /** The read of one record, and whether its result shows it open. */
  readonly read: string;
  readonly isOpen: (result: unknown) => boolean;
  readonly release: string;
  /** The parts of a record's key: the arguments of the read and of the
   *  release, in their order, by the names both events give them. */
  readonly key: readonly string[];
}

const nonZero = (v: unknown): boolean => typeof v === 'bigint' && v > 0n;

export const PARKED_KINDS = {
  held: {
    parked: parseAbiItem('event HeldLegParked(uint256 indexed loanId, address indexed payer, address asset, uint256 amount, uint256 total)'),
    released: 'HeldLegReleased',
    arrived: 'arrived',
    read: 'getParkedHeldLeg',
    // `(leg, openRecords)`; a zero `leg.payer` means there is no record.
    isOpen: (r) => (r as readonly [{ payer: string }, bigint])[0].payer.toLowerCase() !== ZERO,
    release: 'releaseParkedHeldLeg',
    key: ['loanId', 'payer'],
  },
  seller: {
    parked: parseAbiItem('event SellerInterestParked(uint256 indexed loanId, address indexed seller, address indexed owner, address asset, uint256 amount)'),
    released: 'SellerInterestParkReleased',
    arrived: 'credited',
    read: 'getParkedSellerShare',
    isOpen: nonZero,
    release: 'releaseParkedSellerShare',
    key: ['loanId', 'seller', 'owner', 'asset'],
  },
  treasury: {
    parked: parseAbiItem('event TreasuryShareParked(address indexed owner, address indexed asset, uint256 indexed loanId, uint8 kind, uint256 amount)'),
    released: 'TreasuryShareReleased',
    arrived: 'accrued',
    read: 'getParkedTreasury',
    // `(amount, treasuryFloor)`.
    isOpen: (r) => nonZero((r as readonly bigint[])[0]),
    release: 'releaseParkedTreasury',
    key: ['owner', 'asset'],
  },
} as const satisfies Record<string, ParkedKind>;

export type ParkedKindName = keyof typeof PARKED_KINDS;
const KIND_NAMES = Object.keys(PARKED_KINDS) as ParkedKindName[];
const KIND_OF_EVENT = new Map<string, ParkedKindName>(KIND_NAMES.map((k) => [PARKED_KINDS[k].parked.name, k]));

/** Another caller released the record first: skipped, not refused. */
export const RACES: ReadonlySet<string> = new Set(['NoParkedHeldLeg', 'NoParkedSellerShare', 'NoParkedTreasuryShare']);
const PAUSED_REFUSAL = 'EnforcedPause';

/** The pass's open-work queue on one chain and Diamond. Injected so a run is testable. */
export interface ParkedQueue {
  /** The first block not yet read for parked records (0 when none is recorded). */
  cursor(): Promise<number>;
  setCursor(next: number): Promise<void>;
  enqueue(items: readonly WorkItem<RetryState>[]): Promise<void>;
  open(limit: number): Promise<WorkItem<RetryState>[]>;
  /** Record a refusal: how many so far, and when the record may be tried again. */
  wait(item: WorkItem<RetryState>): Promise<void>;
  touch(items: readonly string[]): Promise<void>;
  finish(items: readonly string[]): Promise<void>;
}

export function d1ParkedQueue(db: KeeperD1, chainId: number, diamond: string): ParkedQueue {
  return {
    cursor: () => getWorkCursor(db, chainId, diamond, WORK_KIND),
    setCursor: (next) => putWorkCursor(db, chainId, diamond, WORK_KIND, next),
    enqueue: (items) => enqueueWork(db, chainId, diamond, WORK_KIND, items),
    open: async (limit) => (await listOpenWorkPage<RetryState>(db, chainId, diamond, WORK_KIND, limit)).items,
    wait: (item) => putWork(db, chainId, diamond, WORK_KIND, item),
    touch: (items) => touchOpenWork(db, chainId, diamond, WORK_KIND, items),
    finish: (items) => finishWork(db, chainId, diamond, WORK_KIND, items),
  };
}

/** What one chain's run reads and signs with. */
export interface ParkedDeps {
  /** Deadline-bound client: single reads, logs and simulations. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the deadline themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  visit: number;
  /** The run's time, unix seconds: what a record's next try is measured by. */
  nowSec: number;
  queue: ParkedQueue;
  /** The block discovery starts from when no cursor is recorded (the Diamond's deploy block). */
  floor: number;
}

export interface ParkedReport {
  chainId: number;
  skipped?: string;
  /** Discovery: blocks read this run (inclusive), records queued, and whether it reached the finalized block. */
  discovery: { from: number; to: number; queued: number; caughtUp: boolean } | null;
  /** Queued records whose next try is still ahead: not read this run. */
  waiting: number;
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

export async function runParkedRelease(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'parkedRelease', 'PARKED_RELEASE_ENABLED')) return;
  const sendDeadline = tick.deadlineMs;
  const visit = runIndex(tick, PASS_CADENCE_SEC * 1000);
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      try {
        const plain = readClient(chain.providers);
        const client = deadlineClient(plain, sendDeadline);
        const diamond = chain.diamond as Address;
        const report = await parkedReleaseOnce(chain.id, diamond, {
          client,
          readClient: plain,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          visit,
          nowSec: Math.floor(Date.now() / 1000),
          queue: d1ParkedQueue(env.KEEPER_DB, chain.id, diamond),
          floor: deploymentFloor(chain.id),
        });
        console.log(describeReport(report));
      } catch (err) {
        console.error(`[keeper] parkedRelease chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}

/** The run's one line for a chain. */
export function describeReport(r: ParkedReport): string {
  if (r.skipped) return `[keeper] parkedRelease chain=${r.chainId}: not worked this run: ${r.skipped}`;
  const d = r.discovery;
  return [
    `[keeper] parkedRelease chain=${r.chainId}`,
    ...(d ? [`parked=blocks ${d.from}..${d.to} queued ${d.queued}${d.caughtUp ? '' : ' (more next run)'}`] : []),
    `records=${r.checked} checked, ${r.open} open, ${r.retired} retired, ${r.waiting} waiting for their next try`,
    `released=${r.released.join(',') || 'none'}`,
    ...(r.landedUnread.length > 0 ? [`landed-event-unread=${r.landedUnread.join(',')}`] : []),
    ...(r.gone.length > 0 ? [`already-released=${r.gone.join(',')}`] : []),
    ...(r.deferred > 0 ? [`deferred=${r.deferred} (taken on later runs)`] : []),
    ...(r.refused.size > 0 ? [`still-refused=${[...r.refused].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.unread.size > 0 ? [`unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ].join(' ');
}

/** A record: its kind, and its key parts as the read and the release take them. */
export interface ParkedRecord {
  kind: ParkedKindName;
  args: readonly (bigint | Address)[];
}

/** The queue item for the record whose key parts `args` carries, or null when one is missing. Pure. */
export function recordKey(kind: ParkedKindName, args: Args): string | null {
  const parts: string[] = [kind];
  for (const name of PARKED_KINDS[kind].key) {
    const v = args[name];
    if (typeof v !== 'bigint' && typeof v !== 'string') return null;
    parts.push(String(v).toLowerCase());
  }
  return parts.join(':');
}

/** The record a queue item names, or null for a malformed item. Pure. */
export function parseRecordKey(item: string): ParkedRecord | null {
  const [name, ...parts] = item.split(':');
  if (!Object.hasOwn(PARKED_KINDS, name!)) return null;
  const kind = name as ParkedKindName;
  const names: readonly string[] = PARKED_KINDS[kind].key;
  if (parts.length !== names.length) return null;
  const args: (bigint | Address)[] = [];
  for (const [i, part] of parts.entries()) {
    if (names[i] === 'loanId' ? !/^\d+$/.test(part) : !/^0x[0-9a-f]{40}$/.test(part)) return null;
    args.push(names[i] === 'loanId' ? BigInt(part) : (part as Address));
  }
  return { kind, args };
}

/**
 * How a record is named to the shared sender, and so in the decision record:
 * its loan (or that it is the treasury's), and a short tag that tells it from
 * another. The decision record stores no wallet (`decisionRecord.ts`), and
 * withholds one given to it, which would make every record of a loan one
 * subject. Pure.
 */
export function recordSubject(key: string): string {
  const [kind, first] = key.split(':');
  return `${kind === 'treasury' ? kind : first}#${keccak256(stringToHex(key)).slice(2, 10)}`;
}

/** One chain's run. Exported for tests. */
export async function parkedReleaseOnce(chainId: number, diamond: Address, deps: ParkedDeps): Promise<ParkedReport> {
  const report: ParkedReport = {
    chainId,
    discovery: null,
    waiting: 0,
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
      pass: 'parkedRelease',
      abi: ABI,
      maxSends: MAX_RELEASES_PER_RUN,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: RACES,
      pausedRefusal: PAUSED_REFUSAL,
      describe: (s) => `the parked payment ${String(s)}`,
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
  const queued = new Map<string, WorkItem<RetryState>>();
  try {
    const page = await deps.queue.open(RECORDS_PER_RUN);
    const records = new Map<string, ParkedRecord>();
    const malformed: string[] = [];
    const waiting: string[] = [];
    for (const it of page) {
      const rec = parseRecordKey(it.item);
      if (rec === null) malformed.push(it.item);
      else if ((it.payload.notBefore ?? 0) > deps.nowSec) waiting.push(it.item);
      else {
        records.set(it.item, rec);
        queued.set(it.item, it);
      }
    }
    if (malformed.length > 0) await deps.queue.finish(malformed);
    // Moved to the back, so a page full of waiting records never hides one that is due.
    await deps.queue.touch(waiting);
    report.waiting = waiting.length;
    const keys = [...records.keys()];
    report.checked = keys.length;
    if (keys.length > 0) {
      const recordCall = (k: string) => {
        const rec = records.get(k)!;
        return [{ address: diamond, abi: ABI, functionName: PARKED_KINDS[rec.kind].read, args: rec.args }];
      };
      const isOpen = (k: string, result: unknown) => PARKED_KINDS[records.get(k)!.kind].isOpen(result);
      const atHead = await settledGroupedRead(deps.readClient, keys, READ_CHUNK, recordCall, 'parkedRelease records', readCutoff, deps.visit, head);
      const gone: string[] = [];
      let unread = 0;
      for (const k of keys) {
        const [r] = atHead.get(k) ?? [];
        if (r?.status !== 'success') {
          unread += 1;
          continue;
        }
        if (isOpen(k, r.result)) open.push(k);
        else gone.push(k);
      }
      if (unread > 0) sender.noteUnread('records', `${unread} queued record(s)`);
      const retired = new Set<string>();
      // Retired only when the finalized block also shows the record gone.
      if (gone.length > 0 && finalized !== null) {
        const atFinal = await settledGroupedRead(deps.readClient, gone, READ_CHUNK, recordCall, 'parkedRelease finalized', readCutoff, deps.visit, finalized);
        const retire = gone.filter((k) => {
          const [r] = atFinal.get(k) ?? [];
          return r?.status === 'success' && !isOpen(k, r.result);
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
    const { kind, args } = parseRecordKey(k)!;
    // eslint-disable-next-line no-await-in-loop
    const res = await sender.call(kind, recordSubject(k), PARKED_KINDS[kind].release, args);
    if (res === 'landed') {
      const arrived = arrivedIn(diamond, k, sender.receipt?.logs ?? []);
      if (arrived === null) report.landedUnread.push(k);
      else report.released.push(`${k} arrived ${arrived}`);
    } else if (sender.refusal !== null) {
      if (RACES.has(sender.refusal.name)) report.gone.push(k);
      else if (!sender.stopped) {
        const item = queued.get(k)!;
        const tries = (item.payload.tries ?? 0) + 1;
        // eslint-disable-next-line no-await-in-loop
        await deps.queue.wait({ item: k, block: item.block, payload: { tries, notBefore: deps.nowSec + retryWaitSec(tries) } });
      }
    }
  }
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}

/** Discovery: the Diamond's three parked-payment events from the cursor to the
 *  finalized block, at most {@link LOG_RANGES_PER_RUN} ranges, queued before the cursor moves. */
async function discover(diamond: Address, deps: ParkedDeps, cutoff: number): Promise<ParkedReport['discovery']> {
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
      deps.client.getLogs({ address: diamond, events: KIND_NAMES.map((k) => PARKED_KINDS[k].parked), fromBlock: lo, toBlock: to }),
    );
    const items = parkedRecords(logs as unknown as readonly ParkedLog[]);
    // eslint-disable-next-line no-await-in-loop
    await deps.queue.enqueue(items);
    // eslint-disable-next-line no-await-in-loop
    await deps.queue.setCursor(Number(to + 1n));
    queued += items.length;
    from = to + 1n;
  }
  return { from: Number(start), to: Number(from - 1n), queued, caughtUp: from > through };
}

interface ParkedLog {
  eventName: string;
  args: Args;
  blockNumber: bigint | null;
}

/** The records a page of parked-payment logs names, once each. Pure. */
export function parkedRecords(logs: readonly ParkedLog[]): WorkItem<RetryState>[] {
  const out = new Map<string, WorkItem<RetryState>>();
  for (const l of logs) {
    const kind = KIND_OF_EVENT.get(l.eventName);
    const k = kind === undefined ? null : recordKey(kind, l.args);
    if (k !== null && !out.has(k)) out.set(k, { item: k, block: Number(l.blockNumber ?? 0n), payload: {} });
  }
  return [...out.values()];
}

/** What a landed release moved, from its receipt's own event for exactly this
 *  record; null when the receipt does not carry it. */
export function arrivedIn(diamond: Address, key: string, logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[]): bigint | null {
  const { kind } = parseRecordKey(key)!;
  const { released, arrived } = PARKED_KINDS[kind];
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    let ev;
    try {
      ev = decodeEventLog({ abi: ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    } catch {
      continue;
    }
    const args = ev.args as unknown as Args;
    if ((ev.eventName as string | undefined) === released && recordKey(kind, args) === key) return args[arrived] as bigint;
  }
  return null;
}
