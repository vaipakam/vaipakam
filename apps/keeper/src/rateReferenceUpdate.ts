// apps/keeper/src/rateReferenceUpdate.ts
//
// #3337 — the RATE REFERENCE UPDATE pass: the keeper's backing for
// `RateReference.update(asset)`.
//
// The rate reference keeps, per asset, one or more series of a market lending
// rate: the median of the series' agreeing sources, stepped and capped by the
// series' own configuration. A source's reading is how much its market's
// borrowing index has grown since the series' last update, stated as a yearly
// rate, so the update also notes every index for the next one. More than half
// of the sources a series names have to agree. A proposed series has no figure
// until its first agreed update, and can't open before it. An asset has one live series at a time (#4173):
// opening a newer one retires the last at once. Nothing in the protocol writes a series by
// itself. `update(asset)` is permissionless and folds every source of each
// series the asset has written (its newest series and a proposed one waiting
// to open) into the reference, its
// index and its hourly and daily checkpoints. The caller chooses nothing: it
// only says WHEN. A series updated less than its minimum spacing ago is left
// as it is, so an early or repeated call costs gas and changes nothing.
//
// Unrun, a series goes stale `stalenessIntervals` intervals after its last
// update (3 × 1 hour at the defaults), and from then every read of it reports
// the reference unavailable: a market-linked rate limit cannot be used and no
// band is offered. Never a wrong figure, but every rate link is refused.
//
// Each run (every five minutes; a series that would pass its interval before
// the next run is written in this one, so it is not a cadence late), per chain
// with a Diamond:
//
//   1. Which reference: the Diamond's `getRateReference()` (the registry's
//      RATE_REFERENCE pointer, which is the reference in force; the
//      deployment artifact's key can lag it). A Diamond from before #3337
//      refuses the read, and one with the pointer unset answers zero; both
//      are named and the chain is skipped.
//   2. Which assets, from the reference itself: `seriesCount`, then every
//      series (`seriesOf`), at the head block. Each asset with a Pending or
//      Live series is a candidate. A series another one replaced is no
//      longer written, so it makes no asset a candidate.
//   3. For each candidate, the series `update` would write (`newestSeries` and
//      `pendingSeries`) and each one's spacing and interval (`configOf`).
//      An asset is DUE when at least one written series is past its minimum
//      spacing (otherwise the update would write nothing) and waiting for the
//      next run would leave it past its interval: `age + cadence > interval`.
//      So an hourly series is written once an hour, within a cadence of its
//      interval, and a run that finds nothing due sends nothing. A written newest series already past its
//      staleness window is named: its rate links are refused until this run
//      lands.
//   4. Send `update(asset)` for the due assets, one asset to a call, at most
//      MAX_SENDS_PER_RUN calls, simulated first, the order rotating by run.
//      Each landed call is checked against its `SeriesUpdated` events from
//      the reference: which series it wrote and what the quorum decided
//      (accepted, or held: a source muted, too few readings, no agreement).
//      A held update is still an update (the series stays fresh and records
//      the hold). One held update is ordinary when a source was unreadable at
//      the last one: its index was not noted then, so it counts again from the
//      update after this; the run line names it so an operator sees the sources
//      disagree. A series the run expected to write and the call did not
//      (another caller wrote it first) is named.
//
// Gas: each source read is given a fixed budget and the reference refuses
// with `UpdateOutOfGas` when too little is left for one, so a call's limit
// must cover every source. The send's gas is estimated from the same call,
// which finds that limit; a refusal is recorded like any other.
//
// Gated by KEEPER_ENABLED + RATE_REFERENCE_UPDATE_ENABLED. Ships disarmed.

import { decodeEventLog, type Abi, type Address, type Hex, type Log, type PublicClient } from 'viem';
import { RateLinkFacetABI, RateReferenceABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline, settledGroupedRead, type BatchResult } from './batchRead';
import { boundedCall } from './passReader';
import { classify, shortErr } from './callErrors';
import { readCutoffMs, priorStageCutoffMs, runIndex } from './runWindow';
import { walkFrom } from './rotate';
import { StepSender } from './stepSender';
import { readClient } from './providers';

export const ABI = [...(RateReferenceABI as Abi), ...(RateLinkFacetABI as Abi)] as Abi;

/** Every minute. Scheduled FROM this constant (passSchedule.ts), and the
 *  due rule reads it: a series is written when waiting one more cadence
 *  would leave it past its interval. A run with nothing due reads and sends
 *  nothing more than its few reads. */
export const PASS_CADENCE_SEC = 5 * 60;

/** `update` calls per chain per run, one asset each. An asset's update
 *  writes up to the reference's live-series limit plus a pending one, each
 *  reading at most five sources, so one asset is one call. More due assets
 *  are taken first on the next run (the order rotates). */
export const MAX_SENDS_PER_RUN = 10;

export const RECEIPT_TIMEOUT_MS = 30_000;

/** Calls in one multicall of the series and per-asset reads. */
const READ_CHUNK = 100;

/** `IRateReference.SeriesState`. */
export const SERIES_STATE = { None: 0, Pending: 1, Live: 2, Cancelled: 3, Replaced: 4 } as const;

/** `IRateReference.Outcome`, as the run line names it. */
export const OUTCOME_NAMES = ['Accepted', 'HeldMuted', 'HeldFewReadings', 'HeldNoAgreement'] as const;

/** `NoReference(asset)`: every series of the asset closed between the read
 *  and the send (governance cancelled the pending one, say). Nothing is left
 *  to write, so it is a skip, not a refusal. */
const RACES: ReadonlySet<string> = new Set(['NoReference']);
/** The reference takes no pause; named for the sender's contract and never
 *  expected. */
const PAUSED_REFUSAL = 'EnforcedPause';

/** One series as the run reads it. */
export interface SeriesView {
  id: number;
  asset: Address;
  state: number;
  lastUpdate: bigint;
}

/** One series' fixed timing, from `configOf`. */
export interface SeriesTiming {
  interval: number;
  minSpacing: number;
}

/** One series the reference's update wrote, from its `SeriesUpdated` event. */
export interface SeriesWrite {
  asset: Address;
  seriesId: number;
  outcome: number;
}

/** One chain's run, as its log line states it. */
export interface RateReferenceReport {
  chainId: number;
  /** Why the chain was not worked this run, when it was not. */
  skipped?: string;
  /** The reference the Diamond reads, when it was read. */
  reference: Address | null;
  /** Series the reference has ever had (`seriesCount`). */
  seriesCount: number;
  /** Assets with a Pending or Live series. */
  assets: number;
  /** Due this run. */
  due: number;
  /** Written series the run read, all assets. */
  written: number;
  /** Newest series already past their staleness window when read: their
   *  rate links are refused until an update lands. */
  stale: number[];
  /** What each landed call wrote, series by series. */
  updates: SeriesWrite[];
  /** Series the run expected a landed call to write and it did not (another
   *  caller wrote them first). */
  notWritten: number[];
  /** Due but not sent this run (the send budget, the deadline or a stop);
   *  the next run reads them again. */
  deferred: number;
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
}

export interface RateReferenceDeps {
  /** The deadline-bound client: chain id, head block, the probes. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the cutoff themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  /** Which run this is (`runIndex`): where the asset order starts. */
  visit: number;
}

export async function runRateReferenceUpdate(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'rateReferenceUpdate', 'RATE_REFERENCE_UPDATE_ENABLED')) return;
  const sendDeadline = tick.deadlineMs;
  const visit = runIndex(tick, PASS_CADENCE_SEC * 1000);
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  // Chains side by side (runWindow.ts, rule 1): each has its own nonce lane.
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      try {
        const plain = readClient(chain.providers);
        const client = deadlineClient(plain, sendDeadline);
        const report = await updateOnce(chain.id, chain.diamond as Address, {
          client,
          readClient: plain,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          visit,
        });
        console.log(describeReport(report));
      } catch (err) {
        console.error(`[keeper] rateReferenceUpdate chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}

/** A `seriesOf` result as the run reads it, or undefined when it did not
 *  come back. Pure. */
export function seriesView(id: number, read: BatchResult | undefined): SeriesView | undefined {
  if (read?.status !== 'success') return undefined;
  const s = read.result as { asset: Address; state: number | bigint; lastUpdate: bigint };
  return { id, asset: s.asset.toLowerCase() as Address, state: Number(s.state), lastUpdate: BigInt(s.lastUpdate) };
}

/** Whether `update` would write a series of this age and whether it is due:
 *  `writes` when it is past its minimum spacing; `due` when it writes and
 *  waiting one more cadence would leave it past its interval. Pure. */
export function seriesDue(ageSec: number, timing: SeriesTiming, cadenceSec: number = PASS_CADENCE_SEC): { writes: boolean; due: boolean } {
  const writes = ageSec >= timing.minSpacing;
  return { writes, due: writes && ageSec + cadenceSec > timing.interval };
}

/** Whether a series of this age is past its staleness window, the way the
 *  reference's reads judge it (`age > stalenessIntervals × interval`). Pure. */
export function isStale(ageSec: number, interval: number, stalenessIntervals: number): boolean {
  return ageSec > stalenessIntervals * interval;
}

/** The series a landed call wrote, from its `SeriesUpdated` events emitted
 *  by `reference`. Pure. */
export function writesIn(reference: Address, logs: readonly Log[]): SeriesWrite[] {
  const out: SeriesWrite[] = [];
  for (const log of logs) {
    if (log.address.toLowerCase() !== reference.toLowerCase()) continue;
    let ev;
    try {
      ev = decodeEventLog({ abi: ABI, data: log.data as Hex, topics: log.topics as [Hex, ...Hex[]] });
    } catch {
      continue; // not an event this ABI names, so not an update
    }
    if (ev.eventName !== 'SeriesUpdated') continue;
    const args = ev.args as unknown as { asset: Address; seriesId: number | bigint; outcome: number | bigint };
    out.push({ asset: args.asset.toLowerCase() as Address, seriesId: Number(args.seriesId), outcome: Number(args.outcome) });
  }
  return out;
}

/** The run's one line for a chain. */
export function describeReport(r: RateReferenceReport): string {
  const head = `[keeper] rateReferenceUpdate chain=${r.chainId}`;
  const unread = r.unread.size > 0 ? ` unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}` : '';
  if (r.skipped) return `${head}: not worked this run: ${r.skipped}${unread}`;
  const accepted = r.updates.filter((u) => u.outcome === 0);
  const held = r.updates.filter((u) => u.outcome !== 0);
  const parts = [
    head,
    `reference=${r.reference}`,
    `series=${r.seriesCount}`,
    `assets=${r.assets}`,
    `written-series=${r.written}`,
    `due=${r.due}`,
    `updated=${r.updates.length}`,
    `accepted=${accepted.length}`,
    ...(held.length > 0 ? [`held=${held.map((u) => `${u.seriesId}(${OUTCOME_NAMES[u.outcome] ?? `outcome ${u.outcome}`})`).join(',')}`] : []),
    ...(r.stale.length > 0 ? [`stale-when-read=${r.stale.join(',')} (rate links refused until updated)`] : []),
    ...(r.notWritten.length > 0 ? [`not-written=${r.notWritten.join(',')} (another caller wrote them first)`] : []),
    ...(r.deferred > 0 ? [`deferred=${r.deferred} (taken first next run)`] : []),
    ...(r.refused.size > 0 ? [`refused=${[...r.refused].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(unread ? [unread.trim()] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ];
  return parts.join(' ');
}

/** One chain's run. Exported for tests. */
export async function updateOnce(chainId: number, diamond: Address, deps: RateReferenceDeps): Promise<RateReferenceReport> {
  const sender = new StepSender(
    {
      pass: 'rateReferenceUpdate',
      abi: ABI,
      maxSends: MAX_SENDS_PER_RUN,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: RACES,
      pausedRefusal: PAUSED_REFUSAL,
      describe: (s) => `asset ${s}`,
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: RateReferenceReport = {
    chainId,
    reference: null,
    seriesCount: 0,
    assets: 0,
    due: 0,
    written: 0,
    stale: [],
    updates: [],
    notWritten: [],
    deferred: 0,
    refused: sender.refused,
    unread: sender.unread,
    stopped: null,
  };
  // Stages, each reserving the later ones' time (runWindow.ts, rule 3): the
  // probes, then the series, then the per-asset reads before the sends.
  const readCutoff = readCutoffMs(deps.sendDeadline);
  const seriesCutoff = priorStageCutoffMs(readCutoff);
  const probeCutoff = priorStageCutoffMs(seriesCutoff);
  const late = 'the run deadline passed during its first reads';

  // The RPC must answer for this chain: a deterministic deployment can put a
  // Diamond at the same address on another chain.
  let served: number;
  try {
    served = await boundedCall(probeCutoff, 'the chain id', () => deps.client.getChainId());
  } catch (err) {
    return { ...report, skipped: err instanceof PastRunDeadline ? late : `the RPC's chain id could not be read (${shortErr(err)})` };
  }
  if (served !== chainId) return { ...report, skipped: `the RPC configured for chain ${chainId} serves chain ${served}` };

  // The reference in force, from the Diamond's registry pointer.
  let reference: Address;
  try {
    reference = (await boundedCall(probeCutoff, 'the rate reference', () =>
      deps.client.readContract({ address: diamond, abi: ABI, functionName: 'getRateReference' }),
    )) as Address;
  } catch (err) {
    if (err instanceof PastRunDeadline) return { ...report, skipped: late };
    const c = classify(err);
    return {
      ...report,
      skipped:
        'refused' in c
          ? `this Diamond does not answer getRateReference (${c.refused}), so it carries no #3337 rate reference`
          : `the Diamond's rate reference could not be read (${c.unread})`,
    };
  }
  if (/^0x0{40}$/i.test(reference)) {
    return { ...report, skipped: "the Diamond reads no rate reference (the registry's RATE_REFERENCE pointer is unset), so there is no series to write" };
  }
  report.reference = reference;

  // The head block, the reference's series count and its staleness setting.
  let block: { number: bigint | null; timestamp: bigint };
  let count: number;
  let stalenessIntervals: number;
  try {
    block = await boundedCall(probeCutoff, 'the head block', () => deps.client.getBlock());
    const at = block.number ?? undefined;
    const [c, st] = await Promise.all([
      boundedCall(probeCutoff, 'the series count', () =>
        deps.client.readContract({ address: reference, abi: ABI, functionName: 'seriesCount', blockNumber: at }),
      ),
      boundedCall(probeCutoff, "the reference's settings", () =>
        deps.client.readContract({ address: reference, abi: ABI, functionName: 'settings', blockNumber: at }),
      ),
    ]);
    count = Number(c as number | bigint);
    stalenessIntervals = Number((st as { stalenessIntervals: number | bigint }).stalenessIntervals);
  } catch (err) {
    if (err instanceof PastRunDeadline) return { ...report, skipped: late };
    const c = classify(err);
    return { ...report, skipped: `the reference ${reference} could not be read (${'refused' in c ? c.refused : c.unread})` };
  }
  report.seriesCount = count;
  if (count === 0) return { ...report, skipped: `the reference ${reference} has no series yet, so there is nothing to write` };
  const now = Number(block.timestamp);
  const at = block.number ?? undefined;

  // Every series, at the run's block.
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  const seriesReads = await settledGroupedRead(
    deps.readClient,
    ids,
    READ_CHUNK,
    (id) => [{ address: reference, abi: ABI, functionName: 'seriesOf', args: [id] }],
    `rateReferenceUpdate series chain=${chainId}`,
    seriesCutoff,
    deps.visit,
    at,
  );
  const views = new Map<number, SeriesView>();
  let seriesUnread = 0;
  for (const id of ids) {
    const v = seriesView(id, seriesReads.get(id)?.[0]);
    if (v === undefined) seriesUnread += 1;
    else views.set(id, v);
  }
  if (seriesUnread > 0) sender.noteUnread('series', `${seriesUnread} of ${count} series`);
  const assets = [
    ...new Set([...views.values()].filter((v) => v.state === SERIES_STATE.Pending || v.state === SERIES_STATE.Live).map((v) => v.asset)),
  ];
  report.assets = assets.length;
  if (assets.length === 0) {
    return {
      ...report,
      skipped:
        seriesUnread > 0
          ? `no pending or live series among the ${views.size} read, and ${seriesUnread} were not read, so whether any asset is due is unknown this run`
          : 'no asset has a pending or live series, so there is nothing to write',
    };
  }

  // What each asset's update would write.
  const writtenReads = await settledGroupedRead(
    deps.readClient,
    assets,
    READ_CHUNK,
    (asset) => [
      { address: reference, abi: ABI, functionName: 'newestSeries', args: [asset] },
      { address: reference, abi: ABI, functionName: 'pendingSeries', args: [asset] },
    ],
    `rateReferenceUpdate assets chain=${chainId}`,
    readCutoff,
    deps.visit,
    at,
  );
  const writtenBy = new Map<Address, number[]>();
  let assetsUnread = 0;
  for (const asset of assets) {
    const [newest, pending] = writtenReads.get(asset) ?? [];
    if (newest?.status !== 'success' || pending?.status !== 'success') {
      assetsUnread += 1;
      continue;
    }
    const n = Number(newest.result as number | bigint);
    const p = Number(pending.result as number | bigint);
    writtenBy.set(asset, [n, p].filter((id) => id !== 0));
  }
  if (assetsUnread > 0) sender.noteUnread('assets', `the written series of ${assetsUnread} asset(s)`);
  const writtenIds = [...new Set([...writtenBy.values()].flat())];
  report.written = writtenIds.length;

  const configReads = await settledGroupedRead(
    deps.readClient,
    writtenIds,
    READ_CHUNK,
    (id) => [{ address: reference, abi: ABI, functionName: 'configOf', args: [id] }],
    `rateReferenceUpdate configs chain=${chainId}`,
    readCutoff,
    deps.visit,
    at,
  );
  const timing = new Map<number, SeriesTiming>();
  for (const id of writtenIds) {
    const r = configReads.get(id)?.[0];
    if (r?.status !== 'success') continue;
    const c = r.result as { interval: number | bigint; minSpacing: number | bigint };
    timing.set(id, { interval: Number(c.interval), minSpacing: Number(c.minSpacing) });
  }
  const configsUnread = writtenIds.length - timing.size;
  if (configsUnread > 0) sender.noteUnread('configs', `the timing of ${configsUnread} series`);

  // Due assets, and the series each is expected to write.
  const due: Address[] = [];
  const expected = new Map<Address, number[]>();
  for (const [asset, list] of writtenBy) {
    const writes: number[] = [];
    let isDue = false;
    for (const id of list) {
      const v = views.get(id);
      const t = timing.get(id);
      if (v === undefined || t === undefined) continue; // named above as unread
      const age = Math.max(0, now - Number(v.lastUpdate));
      const d = seriesDue(age, t);
      if (d.writes) writes.push(id);
      if (d.due) isDue = true;
      if (v.state === SERIES_STATE.Live && isStale(age, t.interval, stalenessIntervals)) report.stale.push(id);
    }
    if (isDue) {
      due.push(asset);
      expected.set(asset, writes);
    }
  }
  report.stale.sort((a, b) => a - b);
  report.due = due.length;

  // Rotated by run, so a budget-capped run leaves a different tail each time.
  for (const [i, asset] of walkFrom(due, deps.visit).entries()) {
    if (sender.stopped || i >= MAX_SENDS_PER_RUN) {
      report.deferred += 1;
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const res = await sender.call('update', asset, 'update', [asset], 0n, undefined, reference);
    if (res === 'skipped') report.deferred += 1;
    if (res !== 'landed') continue;
    const wrote = writesIn(reference, (sender.receipt?.logs ?? []) as Log[]).filter((w) => w.asset === asset);
    report.updates.push(...wrote);
    const got = new Set(wrote.map((w) => w.seriesId));
    for (const id of expected.get(asset) ?? []) if (!got.has(id)) report.notWritten.push(id);
  }
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}
