// Changes of prices and settings that are due and that nobody carried out.
//
// The price-feed registry and the price guard both make a change wait out a
// delay, and then let it be applied for a limited time: one that nobody
// applies lapses and leaves the current entry in place. Applying it is a
// person's step, so nothing else says that it is still waiting. This
// read-only pass tells the ops chat, once a day per change while it holds.
//
//   1. THE REGISTRY numbers its proposals, so the newest PROPOSALS_PER_LOOK
//      are read from the count down. Older ones are not looked at, and the
//      run line says so when there are any.
//   2. THE GUARD keeps one waiting change per (kind, subject) and no list of
//      them. The (kind, subject) pairs come from its own `ChangeProposed`
//      logs, up to the finalized block, into the keeper's open-work queue;
//      what is waiting NOW is then asked of the guard, never read from a log.
//      A pair is retired once the finalized block shows nothing waiting.
//      The logs are read from the Diamond's deploy block: a change asked for
//      before that was asked for by an earlier owner, and is void.
//   3. A source's REMOVAL has one slot per source, so each is asked directly.
//
// A change is due when its time has come by the latest block's own clock and
// the contract still answers it as waiting (a lapsed, cancelled, applied or
// superseded one is not). Every due change of a chain goes in one post, each
// under its own key; the key is dropped once the change is no longer due. A
// guard change's key names the pair, not the proposal: a new change to the
// same pair waits at least seven days on a main network, so the old key is
// long gone by then (a test network may have no delay, and there a second
// change to one pair within a day can wait for the next daily post).
//
// A read that fails is reported in the run line and changes no alert state.
// Read-only: it sends no transaction and never carries a change out. Posted
// unfenced (no chain id to the digest): neither contract is part of the
// Diamond's epoch. Gated by KEEPER_ENABLED + PRICE_CHANGE_DUE_ALERT_ENABLED.
// Ships disarmed.

import { getAbiItem, type Abi, type AbiEvent, type Address, type Hex, type PublicClient } from 'viem';
import { OracleAdminFacetABI, PriceGuardABI, VaipakamFeedRegistryABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env, KeeperD1 } from './env';
import { getChainConfigs } from './env';
import { passIsArmed } from './keeper';
import type { PassTick } from './passSchedule';
import { sendOpsAlertDigest, type OpsAlertEntry, type OpsAlertOutcome } from './opsAlert';
import {
  clearOpsAlerts,
  deploymentFloor,
  enqueueWork,
  finishWork,
  getWorkCursor,
  listOpenWorkPage,
  putWorkCursor,
  touchOpenWork,
  type WorkItem,
} from './db';
import { shortErr } from './callErrors';
import { deadlineClient } from './batchRead';
import { readClient } from './providers';

/** How often a change that is still due is told again. */
export const ALERT_INTERVAL_SEC = 24 * 3600;
/** How often a chain is looked at; a due change stays applicable for days. */
export const LOOK_INTERVAL_MS = 3600 * 1000;
/** How soon a look with something unread is tried again. */
export const RETRY_AFTER_MS = 5 * 60 * 1000;
/** The registry's newest proposals read per look. */
export const PROPOSALS_PER_LOOK = 200;
/** The guard's queued pairs read per look; the rest rotate. */
export const PAIRS_PER_LOOK = 100;
/** Blocks per log query, and how many queries one look makes. */
export const LOG_RANGE = 5_000n;
export const LOG_RANGES_PER_LOOK = 20;
/** Reads in flight at once. */
const READS_AT_ONCE = 10;

const GUARD_ABI = PriceGuardABI as Abi;
const REGISTRY_ABI = VaipakamFeedRegistryABI as Abi;
const DIAMOND_ABI = OracleAdminFacetABI as Abi;
const CHANGE_PROPOSED = getAbiItem({ abi: GUARD_ABI, name: 'ChangeProposed' }) as AbiEvent;
const ZERO = '0x0000000000000000000000000000000000000000';
const WORK_KIND = 'price_change' as const;

/** The registry's `State.Pending`. */
export const PROPOSAL_PENDING = 1;

/** The guard's `Kind`, in its own order (pinned to the source by the tests). */
export const GUARD_KINDS = [
  'FeedRegistry',
  'Weth',
  'EthNumeraireFeed',
  'EthPadFeed',
  'PadNumeraireRateFeed',
  'SequencerFeed',
  'PythOracle',
  'PythFeedId',
  'PythMaxStaleness',
  'PythMaxDeviationBps',
  'PythConfidenceMaxBps',
  'SecondarySource',
  'SecondaryMaxDeviationBps',
  'SecondaryMaxStaleness',
  'FeedMaxStaleness',
  'FeedMinAnswer',
  'StableRef',
  'AssetDirectFeed',
  'SecondaryEnabled',
  'Delay',
  'RateBinding',
  'RateObservation',
  'RateSourceEnabled',
  'PriceFloor',
  'SequencerUnknownCap',
  'CrossCheckFeed',
  'CrossCheckReadingMaxAge',
  'CrossCheckNeedAfter',
  'CrossCheckWaitCap',
  'CrossCheckEnabled',
  'LastResortWait',
  'LastSaleLength',
  'LastSaleHalvings',
  'LongWait',
] as const;

/** The guard's `Source`, in its own order (pinned to the source by the tests). */
export const GUARD_SOURCES = ['Tellor', 'Api3', 'Dia'] as const;

/** The time of a chain's next look. Pure. */
export function nextLookMs(complete: boolean, nowMs: number): number {
  return nowMs + (complete ? LOOK_INTERVAL_MS : RETRY_AFTER_MS);
}

/** Per chain, the time before which the pass does not look again. Process
 *  memory: a restart only means one early look. */
const nextLookAt = new Map<number, number>();

/** Forget every chain's next look (tests). */
export function resetPriceChangeLooks(): void {
  nextLookAt.clear();
}

/** One pair the guard's logs named. */
export interface GuardPair {
  kind: number;
  subject: Hex;
}

/** A change whose wait is over. */
export interface DueChange {
  key: string;
  contract: Address;
  /** What it changes, and the call a person makes to apply it. */
  what: string;
  call: string;
  /** Unix seconds: due since, and the last moment it can be applied. */
  dueAt: bigint;
  lapsesAt: bigint;
}

/** The queue's name for a pair. */
export const pairItem = (p: GuardPair): string => `${p.kind}:${p.subject.toLowerCase()}`;

const keyOf = (chainId: number, contract: Address, name: string): string => `price-change-due:${chainId}:${contract.toLowerCase()}:${name}`;
export const proposalKey = (chainId: number, registry: Address, id: bigint): string => keyOf(chainId, registry, `proposal:${id}`);
export const pairKey = (chainId: number, guard: Address, p: GuardPair): string => keyOf(chainId, guard, `change:${pairItem(p)}`);
export const removalKey = (chainId: number, guard: Address, source: number): string => keyOf(chainId, guard, `removal:${source}`);

/** What a guard change names, in words. Pure. */
export function pairLabel(p: GuardPair): string {
  const kind = GUARD_KINDS[p.kind] ?? `kind ${p.kind}`;
  const n = BigInt(p.subject);
  if (kind === 'SecondarySource' || kind === 'SecondaryEnabled') return `${kind} of ${GUARD_SOURCES[Number(n)] ?? `source ${n}`}`;
  if (n === 0n) return kind;
  // An asset or a feed is a left-padded address; a symbol fills from the left.
  return `${kind} of ${n < 1n << 160n ? `0x${p.subject.slice(26)}` : p.subject}`;
}

const utc = (sec: bigint): string => `${new Date(Number(sec) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** The post's line for one due change. Pure. */
export function dueEntry(d: DueChange): OpsAlertEntry {
  return {
    key: d.key,
    id: d.what,
    detail: `due since ${utc(d.dueAt)}; lapses after ${utc(d.lapsesAt)} if nobody applies it. ${d.call} on ${d.contract}.`,
  };
}

/** The guard's pairs, as the keeper's queue holds them. */
export interface PairQueue {
  cursor(): Promise<number>;
  setCursor(next: number): Promise<void>;
  enqueue(items: readonly WorkItem<GuardPair>[]): Promise<void>;
  open(limit: number): Promise<GuardPair[]>;
  touch(items: readonly string[]): Promise<void>;
  finish(items: readonly string[]): Promise<void>;
}

/** The queue under the GUARD's address: a new Diamond on the same guard does
 *  not start it again, and a new guard starts its own. */
export function d1PairQueue(db: KeeperD1, chainId: number, guard: Address): PairQueue {
  return {
    cursor: () => getWorkCursor(db, chainId, guard, WORK_KIND),
    setCursor: (next) => putWorkCursor(db, chainId, guard, WORK_KIND, next),
    enqueue: (items) => enqueueWork(db, chainId, guard, WORK_KIND, items),
    open: async (limit) => (await listOpenWorkPage<GuardPair>(db, chainId, guard, WORK_KIND, limit)).items.map((i) => i.payload),
    touch: (items) => touchOpenWork(db, chainId, guard, WORK_KIND, items),
    finish: (items) => finishWork(db, chainId, guard, WORK_KIND, items),
  };
}

export interface PriceChangeDeps {
  client: PublicClient;
  queue: (guard: Address) => PairQueue;
  /** The block discovery starts from when no cursor is recorded. */
  floor: number;
  send: (header: (count: number) => string, entries: readonly OpsAlertEntry[], footer: string) => Promise<OpsAlertOutcome>;
  clear: (keys: readonly string[]) => Promise<void>;
}

export interface PriceChangeReport {
  chainId: number;
  guard: Address | null;
  registry: Address | null;
  due: DueChange[];
  /** What was read and is not due. */
  notDue: number;
  outcome: OpsAlertOutcome | 'none';
  /** What this look could not read, or did not reach. */
  unread: string[];
  /** Notes that are no failure: older proposals not looked at, logs to come. */
  notes: string[];
}

/** `work` over `items`, a few at a time; a failed one answers null. */
async function eachOf<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<(R | null)[]> {
  const out: (R | null)[] = [];
  for (let i = 0; i < items.length; i += READS_AT_ONCE) {
    // eslint-disable-next-line no-await-in-loop
    const page = await Promise.allSettled(items.slice(i, i + READS_AT_ONCE).map(work));
    for (const r of page) out.push(r.status === 'fulfilled' ? r.value : null);
  }
  return out;
}

/** What one part of a look found. */
interface Found {
  due: DueChange[];
  /** Keys whose change was read and is not due. */
  clear: string[];
  unread: string[];
  notes: string[];
}

const found = (): Found => ({ due: [], clear: [], unread: [], notes: [] });

/** The registry's part of a look. */
async function lookAtRegistry(chainId: number, registry: Address, client: PublicClient, now: bigint): Promise<Found> {
  const f = found();
  const readRegistry = (functionName: string, args: readonly unknown[] = []) => client.readContract({ address: registry, abi: REGISTRY_ABI, functionName, args });
  const count = BigInt((await readRegistry('proposalCount')) as bigint);
  const ids: bigint[] = [];
  for (let id = count; id > 0n && ids.length < PROPOSALS_PER_LOOK; id--) ids.push(id);
  if (count > BigInt(ids.length)) f.notes.push(`registry proposals 1..${count - BigInt(ids.length)} not looked at`);
  const states = await eachOf(ids, async (id): Promise<DueChange | 'not due'> => {
    const p = (await readRegistry('proposals', [id])) as readonly unknown[];
    const dueAt = BigInt(p[3] as bigint);
    if (Number(p[5]) !== PROPOSAL_PENDING || dueAt > now) return 'not due';
    return {
      key: proposalKey(chainId, registry, id),
      contract: registry,
      what: `price-feed proposal ${id}`,
      call: `Applied with execute(${id}, the proposal's own changes)`,
      dueAt,
      lapsesAt: BigInt((await readRegistry('lapsesAt', [id])) as bigint),
    };
  });
  states.forEach((s, i) => {
    if (s === null) f.unread.push(`proposal ${ids[i]}`);
    else if (s === 'not due') f.clear.push(proposalKey(chainId, registry, ids[i]!));
    else f.due.push(s);
  });
  return f;
}

/** The pairs a page of proposal logs names, once each. Pure. */
export function proposedPairs(logs: readonly { args: { kind?: number; subject?: Hex }; blockNumber: bigint | null }[]): WorkItem<GuardPair>[] {
  const out = new Map<string, WorkItem<GuardPair>>();
  for (const l of logs) {
    if (l.args.kind === undefined || l.args.subject === undefined) continue;
    const pair: GuardPair = { kind: Number(l.args.kind), subject: l.args.subject.toLowerCase() as Hex };
    const item = pairItem(pair);
    if (!out.has(item)) out.set(item, { item, block: Number(l.blockNumber ?? 0n), payload: pair });
  }
  return [...out.values()];
}

/** Queue the pairs proposed since the last look, up to `through`. Answers
 *  whether it caught up. */
async function discover(guard: Address, queue: PairQueue, deps: PriceChangeDeps, through: bigint): Promise<boolean> {
  let from = BigInt(Math.max(deps.floor, await queue.cursor()));
  for (let i = 0; i < LOG_RANGES_PER_LOOK && from <= through; i++) {
    const to = from + LOG_RANGE - 1n > through ? through : from + LOG_RANGE - 1n;
    // eslint-disable-next-line no-await-in-loop
    const logs = await deps.client.getLogs({ address: guard, event: CHANGE_PROPOSED, fromBlock: from, toBlock: to });
    // eslint-disable-next-line no-await-in-loop
    await queue.enqueue(proposedPairs(logs as unknown as readonly { args: { kind?: number; subject?: Hex }; blockNumber: bigint | null }[]));
    // eslint-disable-next-line no-await-in-loop
    await queue.setCursor(Number(to + 1n));
    from = to + 1n;
  }
  return from > through;
}

/** The guard's part of a look. */
async function lookAtGuard(chainId: number, guard: Address, deps: PriceChangeDeps, now: bigint): Promise<Found> {
  const f = found();
  const read = (functionName: string, args: readonly unknown[], blockNumber?: bigint) =>
    deps.client.readContract({ address: guard, abi: GUARD_ABI, functionName, args, ...(blockNumber === undefined ? {} : { blockNumber }) });

  const queue = deps.queue(guard);
  let finalized: bigint | null = null;
  try {
    finalized = (await deps.client.getBlock({ blockTag: 'finalized' })).number as bigint;
    if (!(await discover(guard, queue, deps, finalized))) f.unread.push('later proposal logs of the guard (taken on later looks)');
  } catch (err) {
    f.unread.push(`the guard's proposal logs (${shortErr(err)})`);
  }

  const pairs = await queue.open(PAIRS_PER_LOOK);
  if (pairs.length === PAIRS_PER_LOOK) f.notes.push(`${PAIRS_PER_LOOK} queued pairs looked at; any others take their turn`);
  const waitingAt = async (p: GuardPair, block?: bigint): Promise<bigint> =>
    BigInt(((await read('pendingChange', [p.kind, p.subject], block)) as readonly [Hex, bigint])[1]);
  const answers = await eachOf(pairs, async (p): Promise<DueChange | 'waiting' | 'none'> => {
    const dueAt = await waitingAt(p);
    if (dueAt === 0n) return 'none';
    if (dueAt > now) return 'waiting';
    return {
      key: pairKey(chainId, guard, p),
      contract: guard,
      what: `price setting ${pairLabel(p)}`,
      call: `Applied with executeChange(${p.kind}, ${p.subject})`,
      dueAt,
      lapsesAt: BigInt((await read('lapsesAt', [p.kind, p.subject])) as bigint),
    };
  });
  const idle: GuardPair[] = [];
  answers.forEach((a, i) => {
    const p = pairs[i]!;
    if (a === null) f.unread.push(`the change to ${pairLabel(p)}`);
    else if (a === 'none' || a === 'waiting') {
      f.clear.push(pairKey(chainId, guard, p));
      if (a === 'none') idle.push(p);
    } else f.due.push(a);
  });
  // Retired only when the finalized block also shows nothing waiting; the
  // logs up to it are already in, so a later proposal is queued again.
  const retired = new Set<string>();
  if (finalized !== null) {
    const at = finalized;
    const settled = await eachOf(idle, (p) => waitingAt(p, at));
    idle.forEach((p, i) => {
      if (settled[i] === 0n) retired.add(pairItem(p));
    });
    await queue.finish([...retired]);
  }
  await queue.touch(pairs.map(pairItem).filter((i) => !retired.has(i)));

  const sources = GUARD_SOURCES.map((_, i) => i);
  const removals = await eachOf(sources, async (s): Promise<DueChange | 'not due'> => {
    const dueAt = BigInt((await read('secondaryRemovalAt', [s])) as bigint);
    if (dueAt === 0n || dueAt > now) return 'not due';
    return {
      key: removalKey(chainId, guard, s),
      contract: guard,
      what: `removal of the second price source ${GUARD_SOURCES[s]}`,
      call: `Applied with executeSecondaryRemoval(${s})`,
      dueAt,
      lapsesAt: BigInt((await read('secondaryRemovalLapsesAt', [s])) as bigint),
    };
  });
  removals.forEach((r, s) => {
    if (r === null) f.unread.push(`the removal of ${GUARD_SOURCES[s]}`);
    else if (r === 'not due') f.clear.push(removalKey(chainId, guard, s));
    else f.due.push(r);
  });
  return f;
}

/** One chain's look. Exported for tests. */
export async function checkPriceChanges(chain: Pick<ChainConfig, 'id' | 'name'>, diamond: Address, deps: PriceChangeDeps): Promise<PriceChangeReport> {
  const report: PriceChangeReport = { chainId: chain.id, guard: null, registry: null, due: [], notDue: 0, outcome: 'none', unread: [], notes: [] };
  let now: bigint;
  let guard: Address;
  try {
    now = (await deps.client.getBlock({ blockTag: 'latest' })).timestamp;
    guard = (await deps.client.readContract({ address: diamond, abi: DIAMOND_ABI, functionName: 'getPriceGuard' })) as Address;
  } catch (err) {
    report.unread.push(`the price guard's address (${shortErr(err)})`);
    return report;
  }
  if (guard.toLowerCase() === ZERO) {
    report.notes.push('the Diamond names no price guard');
    return report;
  }
  report.guard = guard;

  const parts: Found[] = [];
  try {
    const registry = (await deps.client.readContract({ address: guard, abi: GUARD_ABI, functionName: 'feedRegistry' })) as Address;
    if (registry.toLowerCase() === ZERO) report.notes.push('the guard names no feed registry');
    else {
      report.registry = registry;
      parts.push(await lookAtRegistry(chain.id, registry, deps.client, now));
    }
  } catch (err) {
    report.unread.push(`the feed registry (${shortErr(err)})`);
  }
  try {
    parts.push(await lookAtGuard(chain.id, guard, deps, now));
  } catch (err) {
    report.unread.push(`the guard's changes (${shortErr(err)})`);
  }

  for (const p of parts) {
    report.due.push(...p.due);
    report.notDue += p.clear.length;
    report.unread.push(...p.unread);
    report.notes.push(...p.notes);
  }
  await deps.clear(parts.flatMap((p) => p.clear));
  if (report.due.length > 0) {
    report.outcome = await deps.send(
      (count) => `${count} change(s) of prices or price settings on ${chain.name} (${chain.id}) are due and not carried out:`,
      report.due.map(dueEntry),
      'The keeper does not apply them: a person does, or cancels them. The current entry stays in force until then, and a change that lapses must be proposed again.',
    );
  }
  return report;
}

/** The look's one line for a chain. */
export function describeReport(r: PriceChangeReport): string {
  return [
    `[keeper] priceChangeDue chain=${r.chainId}`,
    `guard=${r.guard ?? 'none'}`,
    `registry=${r.registry ?? 'none'}`,
    `due=${r.due.map((d) => d.what).join(', ') || 'none'}`,
    `notDue=${r.notDue}`,
    `alert=${r.outcome}`,
    ...(r.unread.length > 0 ? [`unread=${r.unread.join('; ')}`] : []),
    ...(r.notes.length > 0 ? [`notes=${r.notes.join('; ')}`] : []),
  ].join(' ');
}

export async function runPriceChangeDue(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'priceChangeDue', 'PRICE_CHANGE_DUE_ALERT_ENABLED')) return;
  const now = Date.now();
  await Promise.all(
    getChainConfigs(env)
      .filter((c) => c.diamond && (nextLookAt.get(c.id) ?? 0) <= now)
      .map(async (chain) => {
        try {
          const report = await checkPriceChanges(chain, chain.diamond as Address, {
            client: deadlineClient(readClient(chain.providers), tick.deadlineMs),
            queue: (guard) => d1PairQueue(env.KEEPER_DB, chain.id, guard),
            floor: deploymentFloor(chain.id),
            send: (header, entries, footer) => sendOpsAlertDigest(env, header, entries, footer, ALERT_INTERVAL_SEC),
            clear: (keys) => clearOpsAlerts(env.KEEPER_DB, keys),
          });
          nextLookAt.set(chain.id, nextLookMs(report.unread.length === 0, now));
          console.log(describeReport(report));
        } catch (err) {
          nextLookAt.set(chain.id, nextLookMs(false, now));
          console.error(`[keeper] priceChangeDue chain=${chain.id} failed: ${shortErr(err)}`);
        }
      }),
  );
}
