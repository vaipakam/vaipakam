// apps/keeper/src/priceDayFill.ts
//
// #3384 — the PAST PRICE DAYS pass: the keeper's backing for
// `PriceRecordFacet.fillPriceDay`, which fills a day before an asset's own
// price record from the answers its price source gave then.
//
// An asset needs NEEDED_DAYS finished days on record before a new loan may read
// more than the lowest tier for it. Without this step a newly listed asset
// waits a month for them. A filled day never replaces one of the platform's
// own, and with fewer than NEEDED_DAYS of its own an asset is held to the
// second tier, whatever was filled.
//
// The contract takes the answers by number only and reads what they say, and
// when, from the source itself. So this pass decides nothing about a price: it
// finds WHICH answers were in force at the 25 full hours of the day.
//
// Each run (hourly), per chain with a Diamond:
//
//   1. The guard, the chain's time, and how many days each asset in use has on
//      record: those of open loans, open offers and active Auto-lend slots,
//      since the record limits the next loan, not the ones already open. Once every asset has enough, that is all a run costs.
//   2. For at most ASSETS_PER_RUN assets short of days: which days are empty
//      before their own record, newest first, and which feeds price them.
//   3. The answers in force at each hour of those days, by halving the
//      feed's current range of answer numbers. All hours move together, so a
//      step is one or two batched requests whatever the number of days.
//   4. A day with a price at too few hours is not sent.
//   5. `fillPriceDay` for the rest, each simulated first.
//
// An asset or a day that cannot be filled is not looked at again for
// RETRY_AFTER_MS, unless the feed or its limits change: past answers don't.
//
// Permissionless, moves no value, pays only gas: a one-time cost per asset.
// Gated by KEEPER_ENABLED + PRICE_DAY_FILL_ENABLED. Ships disarmed.

import type { Abi, Address, PublicClient } from 'viem';
import { OracleAdminFacetABI, PriceGuardABI, PriceRecordFacetABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline, settledGroupedRead, type BatchResult } from './batchRead';
import { boundedCall } from './passReader';
import { classify, shortErr } from './callErrors';
import { readCutoffMs, runIndex } from './runWindow';
import { StepSender } from './stepSender';
import { snapshotAssets } from './dailyOracleSnapshot';
import { openGuardCandidates, trackedPairAssets } from './priceCheckpoint';
import { readClient } from './providers';

/** The three reads of a price feed that keeps its past answers. */
export const FEED_ABI = [
  { type: 'function', name: 'phaseId', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint16' }] },
  {
    type: 'function',
    name: 'latestRoundData',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }],
  },
  {
    type: 'function',
    name: 'getRoundData',
    stateMutability: 'view',
    inputs: [{ type: 'uint80' }],
    outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }],
  },
] as const satisfies Abi;

export const ABI = [...(PriceRecordFacetABI as Abi), ...(OracleAdminFacetABI as Abi), ...(PriceGuardABI as Abi)] as Abi;

/** Hourly, in positionUpkeep's slot. */
export const PASS_CADENCE_SEC = 60 * 60;
/** `LibPriceDays.NEEDED`: the finished days an asset needs. */
export const NEEDED_DAYS = 30;
/** `LibPriceDays.KEPT`: how far back a day may be filled. */
export const KEPT_DAYS = 90;
/** `LibPriceDays.MIN_HOURS`: the full hours of a day that must have a price. */
export const MIN_HOURS = 20;
/** `LibPastPrice.MARKS`: the full hours of a day, both midnights included. */
export const MARKS = 25;
/** Assets whose past answers are searched per chain per run. */
export const ASSETS_PER_RUN = 3;
/** Days filled per chain per run: about 7 million gas at the most. */
export const DAYS_PER_RUN = 10;
export const READ_CHUNK = 150;
export const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
export const RECEIPT_TIMEOUT_MS = 30_000;
/** Halving steps before a search gives up; a feed's range takes about 20. */
const MAX_STEPS = 64;

const HOUR = 3_600n;
const DAY = 86_400n;
const PHASE_SHIFT = 64n;
const ZERO = /^0x0{40}$/i;

/** Another caller filled the day first, or it left the 90 days kept. */
const RACES: ReadonlySet<string> = new Set(['PastDayRefused']);

/** A price feed and the limits its answers are held to (`IPastFeeds`). */
export interface PastFeed {
  feed: Address;
  decimals: number;
  maxAge: number;
  maxAgeOffPeg: number;
  minAnswer: bigint;
  pegLow: bigint;
  pegHigh: bigint;
}

/** One answer: its value and its time. Time 0: the feed has no such answer. */
export interface Answer {
  answer: bigint;
  updatedAt: bigint;
}

/** The answer in force at one full hour; null when the feed has none there. */
export type InForce = ({ id: bigint } & Answer) | null;

/** Whether an answer counted when it was `age` seconds old: the contract's own
 *  rule (`LibPastPrice._counts`). Pure. */
export function counts(f: PastFeed, answer: bigint, age: bigint): boolean {
  if (answer <= 0n || answer < f.minAnswer || age > BigInt(f.maxAge)) return false;
  return age <= BigInt(f.maxAgeOffPeg) || (answer >= f.pegLow && answer <= f.pegHigh);
}

/** The full hours of day `day`, in seconds. Pure. */
export function marksOf(day: number): bigint[] {
  return Array.from({ length: MARKS }, (_, h) => BigInt(day) * DAY + BigInt(h) * HOUR);
}

/** The empty days before an asset's own record that may still be filled, newest
 *  first. `running` is the day being recorded, 0 before the first. Pure. */
export function emptyDays(today: number, running: number, entered: ReadonlySet<number>): number[] {
  const out: number[] = [];
  for (let day = Math.min(running, today) - 1; day >= Math.max(0, today - KEPT_DAYS); day -= 1) if (!entered.has(day)) out.push(day);
  return out;
}

/** The answers to name for one feed's day, or why the day cannot be covered,
 *  with the hours (the ending midnight left out) that have a price. Pure. */
export function coverDay(f: PastFeed, day: number, at: readonly InForce[]): { rounds: bigint[]; priced: boolean[] } | null {
  const rounds: bigint[] = [];
  const priced: boolean[] = [];
  for (const [h, mark] of marksOf(day).entries()) {
    const a = at[h];
    if (!a) return null;
    if (rounds[rounds.length - 1] !== a.id) rounds.push(a.id);
    if (h < MARKS - 1) priced.push(counts(f, a.answer, mark - a.updatedAt));
  }
  return { rounds, priced };
}

/** A feed's past answers could not be read this run. */
class FeedUnread extends Error {
  /** `why` is this pass's own words for the read that got no answer. */
  constructor(readonly why: string) {
    super(why);
  }
}

type Batch = <K>(keys: readonly K[], calls: (k: K) => readonly unknown[], label: string) => Promise<Map<K, BatchResult[]>>;

/** The answer in force at each of `marks`, from the answers of the feed's
 *  current phase; null when the feed keeps none (it has no phase). An answer is
 *  in force from its own time up to the next one's, so the last one found has
 *  none after it and is never named. Throws {@link FeedUnread} when a read got
 *  no answer. */
export async function answersInForce(batch: Batch, feed: Address, marks: readonly bigint[]): Promise<Map<bigint, InForce> | null> {
  const call = (functionName: string, args: readonly unknown[] = []) => ({ address: feed, abi: FEED_ABI, functionName, args });
  const [phaseRead, lastRead] = (await batch([feed], () => [call('phaseId'), call('latestRoundData')], 'feed')).get(feed) ?? [];
  const word = (r: BatchResult | undefined): unknown => {
    if (r?.status === 'success') return r.result;
    const c = classify(r?.error);
    if ('unread' in c) throw new FeedUnread(c.unread);
    return null;
  };
  const phase = word(phaseRead);
  const last = word(lastRead) as readonly [bigint, bigint, bigint, bigint, bigint] | null;
  if (phase === null || BigInt(phase as number) === 0n || last === null) return null;
  const base = BigInt(phase as number) << PHASE_SHIFT;
  if (last[0] >> PHASE_SHIFT !== BigInt(phase as number) || last[0] <= base) return null;

  const seen = new Map<bigint, Answer>([
    [base, { answer: 0n, updatedAt: 0n }],
    [last[0], { answer: last[1], updatedAt: last[3] }],
  ]);
  // Before every mark lies `lo`, after it `hi`; the pair closes in by halves.
  const open = new Map(marks.filter((m) => last[3] > m).map((m) => [m, { lo: base, hi: last[0] }]));
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const mids = new Map<bigint, bigint>();
    for (const [m, r] of open) if (r.hi - r.lo > 1n) mids.set(m, (r.lo + r.hi) >> 1n);
    if (mids.size === 0) break;
    const ask = [...new Set(mids.values())].filter((id) => !seen.has(id));
    // eslint-disable-next-line no-await-in-loop
    const got = await batch(ask, (id) => [call('getRoundData', [id])], 'answers');
    for (const id of ask) {
      const r = word(got.get(id)?.[0]) as readonly [bigint, bigint, bigint, bigint, bigint] | null;
      // A feed that refuses a number has no answer under it.
      seen.set(id, r === null ? { answer: 0n, updatedAt: 0n } : { answer: r[1], updatedAt: r[3] });
    }
    for (const [m, id] of mids) {
      const r = open.get(m)!;
      if (seen.get(id)!.updatedAt <= m) r.lo = id;
      else r.hi = id;
    }
  }
  return new Map(
    marks.map((m) => {
      const id = open.get(m)?.lo;
      const a = id === undefined ? undefined : seen.get(id);
      return [m, id === undefined || a === undefined || a.updatedAt === 0n ? null : { id, ...a }];
    }),
  );
}

export interface FillReport {
  chainId: number;
  skipped?: string;
  watched: number;
  /** Assets short of days that have a first price of their own. */
  short: number;
  /** Assets whose past answers were searched. */
  searched: string[];
  filled: string[];
  /** `asset` or `asset/day` → why it cannot be filled, found this run. */
  cannot: Map<string, string>;
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
}

export interface FillDeps {
  /** Deadline-bound client: single reads and simulations. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the deadline themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  /** Which run this is: what the rotation counts by. */
  visit: number;
  /** The assets in use, {@link assetsToFill}. */
  assets: () => Promise<Address[]>;
  /** What cannot be filled, and until when it is not looked at again. */
  memory: Map<string, number>;
  now: () => number;
}

/** What cannot be filled, kept while the process runs. A restart costs one
 *  more search. */
const cannotFill = new Map<string, number>();

export async function runPriceDayFill(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'priceDayFill', 'PRICE_DAY_FILL_ENABLED')) return;
  const sendDeadline = tick.deadlineMs;
  const visit = runIndex(tick, PASS_CADENCE_SEC * 1000);
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      try {
        const plain = readClient(chain.providers);
        const client = deadlineClient(plain, sendDeadline);
        const report = await fillOnce(chain.id, chain.diamond as Address, {
          client,
          readClient: plain,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          visit,
          assets: () => assetsToFill(env, chain.id, Math.floor(Date.now() / 1000)),
          memory: cannotFill,
          now: Date.now,
        });
        console.log(describeReport(report));
      } catch (err) {
        console.error(`[keeper] priceDayFill chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}

/** The ERC-20 assets of the chain's active loans, open offers and active
 *  Auto-lend slots. A new asset has offers before it has a loan. */
export async function assetsToFill(env: Env, chainId: number, nowSec: number): Promise<Address[]> {
  const [loans, offers, slots] = await Promise.all([
    trackedPairAssets(env, chainId),
    openGuardCandidates(env, chainId, nowSec),
    env.DB.prepare(
      `SELECT lending_asset AS asset FROM auto_lend_slot WHERE chain_id = ?1 AND active = 1
       UNION
       SELECT collateral_asset FROM auto_lend_slot WHERE chain_id = ?1 AND active = 1`,
    )
      .bind(chainId)
      .all<{ asset: string }>(),
  ]);
  const all = [
    ...loans,
    ...offers.flatMap((o) => [o.lendingAsset, ...o.collateralAssets]),
    // A basket slot's key names no collateral asset.
    ...(slots.results ?? []).map((r) => r.asset).filter((a) => !ZERO.test(a)),
  ];
  return snapshotAssets(all, chainId, 'priceDayFill');
}

/** The run's one line for a chain. */
export function describeReport(r: FillReport): string {
  const head = `[keeper] priceDayFill chain=${r.chainId}`;
  const list = (xs: readonly string[]) => (xs.length > 0 ? xs.join(',') : 'none');
  const map = (m: Map<string, string>) => [...m].map(([k, v]) => `${k}(${v})`).join(',');
  if (r.skipped) return `${head}: not worked this run: ${r.skipped}`;
  return [
    head,
    `watched=${r.watched}`,
    `short=${r.short}`,
    ...(r.searched.length > 0 ? [`searched=${list(r.searched)}`] : []),
    `filled=${list(r.filled)}`,
    ...(r.cannot.size > 0 ? [`cannot-fill=${map(r.cannot)}`] : []),
    ...(r.refused.size > 0 ? [`refused=${map(r.refused)}`] : []),
    ...(r.unread.size > 0 ? [`unread=${map(r.unread)}`] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ].join(' ');
}

/** One chain's run. Exported for tests. */
export async function fillOnce(chainId: number, diamond: Address, deps: FillDeps): Promise<FillReport> {
  const sender = new StepSender(
    {
      pass: 'priceDayFill',
      abi: ABI,
      maxSends: DAYS_PER_RUN,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: RACES,
      pausedRefusal: 'EnforcedPause',
      describe: (s) => `asset/day ${s}`,
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: FillReport = {
    chainId,
    watched: 0,
    short: 0,
    searched: [],
    filled: [],
    cannot: new Map(),
    refused: sender.refused,
    unread: sender.unread,
    stopped: null,
  };
  const cutoff = readCutoffMs(deps.sendDeadline);
  const batch: Batch = (keys, calls, label) =>
    settledGroupedRead(deps.readClient, keys, READ_CHUNK, calls, `priceDayFill ${label}`, cutoff, deps.visit);

  // 1. The guard, the time, and each asset's days on record.
  let guard: Address;
  let today: number;
  try {
    const served = await boundedCall(cutoff, 'the chain id', () => deps.client.getChainId());
    if (served !== chainId) return { ...report, skipped: `the RPC configured for chain ${chainId} serves chain ${served}` };
    guard = (await boundedCall(cutoff, 'the price guard', () =>
      deps.client.readContract({ address: diamond, abi: ABI, functionName: 'getPriceGuard' }),
    )) as Address;
    if (ZERO.test(guard)) return { ...report, skipped: 'the Diamond names no price guard' };
    const head = await boundedCall(cutoff, 'the latest block', () => deps.client.getBlock());
    today = Number(head.timestamp / DAY);
  } catch (err) {
    const why = err instanceof PastRunDeadline ? 'the run deadline passed during its first reads' : `its first reads failed (${shortErr(err)})`;
    return { ...report, skipped: why };
  }
  let assets: Address[];
  try {
    assets = await deps.assets();
  } catch (err) {
    return { ...report, skipped: `the watched assets could not be read from the indexer (${shortErr(err)})` };
  }
  report.watched = assets.length;
  const view = (functionName: string, asset: Address) => ({ address: diamond, abi: ABI, functionName, args: [asset] });
  const record = await batch(assets, (a) => [view('priceSwing', a), view('getRunningPriceDay', a)], 'records');
  const short: { asset: Address; need: number; running: number }[] = [];
  for (const asset of assets) {
    const [swing, day] = record.get(asset) ?? [];
    if (swing?.status !== 'success' || day?.status !== 'success') {
      sender.noteUnread(`record:${asset}`, sayUnread(swing?.status !== 'success' ? swing : day));
      continue;
    }
    const need = NEEDED_DAYS - Number((swing.result as { daysOnRecord: number }).daysOnRecord);
    const running = Number((day.result as { day: number | bigint }).day);
    // Without a first price of its own an asset has no day before its record.
    if (need > 0 && running > 0) short.push({ asset, need, running });
  }
  report.short = short.length;
  if (short.length === 0) return report;

  // 2. The empty days and the feeds, for the assets short of days.
  const detail = await batch(
    short,
    ({ asset }) => [view('getFinishedPriceDays', asset), { address: guard, abi: ABI, functionName: 'pastFeeds', args: [asset] }],
    'days',
  );
  for (const [key, until] of deps.memory) if (until <= deps.now()) deps.memory.delete(key);
  const waits = (key: string) => deps.memory.has(`${chainId}:${key}`);
  const cannot = (key: string, subject: string, why: string) => {
    deps.memory.set(`${chainId}:${key}`, deps.now() + RETRY_AFTER_MS);
    report.cannot.set(subject, why);
  };
  let room = DAYS_PER_RUN;
  const at = short.length > ASSETS_PER_RUN ? (deps.visit * ASSETS_PER_RUN) % short.length : 0;
  for (const s of [...short.slice(at), ...short.slice(0, at)]) {
    if (report.searched.length >= ASSETS_PER_RUN || room <= 0 || sender.stopped) break;
    const [days, feeds] = detail.get(s) ?? [];
    if (days?.status !== 'success' || feeds?.status !== 'success') {
      sender.noteUnread(`days:${s.asset}`, sayUnread(days?.status !== 'success' ? days : feeds));
      continue;
    }
    const [own, eth] = feeds.result as readonly [PastFeed, PastFeed];
    if (ZERO.test(own.feed)) continue; // no feed of past answers: nothing to search, and nothing was spent
    const inEth = !ZERO.test(eth.feed);
    // What a day's outcome rests on: a changed feed or limit is a new question.
    const basis = [own, ...(inEth ? [eth] : [])].map((f) => Object.values(f).join('/')).join('+').toLowerCase();
    const key = `${s.asset}:${basis}`;
    if (waits(key)) continue;
    const entered = new Set((days.result as readonly { day: number }[]).map((d) => Number(d.day)));
    const want = emptyDays(today, s.running, entered)
      .filter((d) => !waits(`${key}:${d}`))
      .slice(0, Math.min(s.need, room));
    if (want.length === 0) continue;
    report.searched.push(s.asset);

    // 3. The answers in force at each hour.
    const marks = [...new Set(want.flatMap(marksOf))];
    const found: Map<bigint, InForce>[] = [];
    try {
      for (const f of inEth ? [own, eth] : [own]) {
        // eslint-disable-next-line no-await-in-loop
        const answers = await answersInForce(batch, f.feed, marks);
        if (answers === null) break;
        found.push(answers);
      }
    } catch (err) {
      if (!(err instanceof FeedUnread)) throw err;
      sender.noteUnread(`feed:${s.asset}`, err.why);
      continue;
    }
    if (found.length !== (inEth ? 2 : 1)) {
      cannot(key, s.asset, 'its price source keeps no past answers');
      continue;
    }

    // 4 and 5. The days that have enough hours, newest first.
    for (const day of want) {
      if (sender.stopped) break;
      const subject = `${s.asset}/${day}`;
      const mine = marksOf(day);
      const a = coverDay(own, day, mine.map((m) => found[0].get(m)!));
      const b = inEth ? coverDay(eth, day, mine.map((m) => found[1].get(m)!)) : null;
      if (a === null || (inEth && b === null)) {
        cannot(`${key}:${day}`, subject, 'its price source has no answer for the whole day');
        continue;
      }
      const hours = a.priced.filter((ok, h) => ok && (b === null || b.priced[h])).length;
      if (hours < MIN_HOURS) {
        cannot(`${key}:${day}`, subject, `a price at ${hours} of its 24 full hours, ${MIN_HOURS} are needed`);
        continue;
      }
      room -= 1;
      // eslint-disable-next-line no-await-in-loop
      const res = await sender.call('fill', subject, 'fillPriceDay', [s.asset, BigInt(day), a.rounds, b?.rounds ?? []]);
      if (res === 'landed') report.filled.push(subject);
      else if (sender.refusal !== null && res === sender.refusal.name) cannot(`${key}:${day}`, subject, `the contract refuses it (${res})`);
    }
  }
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}

function sayUnread(r: BatchResult | undefined): string {
  const c = classify(r?.error);
  return 'refused' in c ? `the contract refuses the read (${c.refused})` : c.unread;
}
