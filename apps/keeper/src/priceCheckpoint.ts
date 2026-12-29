// apps/keeper/src/priceCheckpoint.ts
//
// #3384 — the PRICE CHECKPOINT pass: the keeper's backing for the #3359
// forced-sale floor's hourly price checkpoints.
//
// `SaleFloorFacet.saleFloorBps` lets a forced sale of deep, calm collateral
// lose less to the market than the full liquidation slippage cap. "Calm" is
// read from two hourly checkpoints: the pair's oracle rate now must be within
// the calm bound of its rate at BOTH of the last two UTC hours'
// checkpoints. `checkpointHourlyPrices(assets)` writes those checkpoints. It
// is permissionless, stores only the oracle's own reading, and is first
// caller per asset per hour. Until something calls it every hour, every
// forced sale reads `NoCheckpoint` and uses the full cap, which is the
// behaviour before #3359. So a missed hour can only send a sale back to the
// full cap for the next two hours. It can never tighten a floor.
//
// Each run (twice an hour, at :11 and :41), per chain with a Diamond:
//
//   1. Which assets, from three readers of the hourly checkpoints:
//      a. The forced-sale floor: every lending and collateral asset of an
//         ACTIVE loan whose two legs are both ERC-20, from the shared
//         indexer's `loans` table. Only such a loan can reach a forced sale
//         that reads the floor, and the calm test needs BOTH legs'
//         checkpoints. A loan opened in a pair nothing else checkpoints reads
//         `NoCheckpoint` for its first two hours, which is the full cap, the
//         safe direction.
//      b. The maker's price-move guard (#3358): both assets of every OPEN
//         offer that carries a guard. A guarded offer fills only when both
//         its assets have a checkpoint in each of the last two hours, so here
//         a missing checkpoint is not the safe direction: it refuses every
//         fill of the offer, however calm the market. The indexer's `offers`
//         table nominates the open offers whose two legs are both ERC-20 (a
//         guard cannot be set on any other) and the Diamond decides which
//         carry a guard (`getOfferPriceGuard`, read at the run's block). A
//         Diamond from before #3358 does not answer it, and the run says so
//         and still writes the floor's assets.
//      c. Funded Auto-lend rules, read directly from the Diamond. Without
//         these two hourly samples the default calm check prevents even
//         the first match in an otherwise idle market.
//      The indexer only nominates: a stale or wrong row costs a read or one
//      asset's gas and records the oracle's own price, and an asset it misses
//      keeps that loan on the full cap or that offer unfillable for the hour.
//   2. Whether the Diamond carries the floor at all (`getSaleFloorConfig`).
//      A Diamond from before #3359 refuses it, and the pass says so rather
//      than sending a call that would revert. The checkpoint writer lives on
//      the floor's facet, so the guard's assets need it too.
//   3. The UTC hour of the head block (the contract files a checkpoint under
//      `block.timestamp / 1 hours`), then, at that block, each asset's
//      checkpoint for the hour and its oracle price (`getAssetPrice`, the
//      reading the contract stores). Due: no checkpoint yet and a price that
//      reads. An asset whose price does not read is NOT sent: the contract
//      would skip it too, and the run says which assets those are.
//   4. Send the due assets, ASSETS_PER_SEND to a call, at most
//      MAX_SENDS_PER_RUN calls, simulated first. Each landed call is checked
//      against its `HourlyPriceCheckpointed` events: which assets it recorded,
//      and under which hour (a send mined after the hour turned files under
//      the next hour, which is still a checkpoint the floor needs). An asset
//      the call did not record (another caller got there first, or its price
//      stopped reading between the read and the send) is named.
//
// The second run in each hour is the retry. It sends only what the first run
// left unrecorded, so a healthy hour costs one transaction per chain.
//
// After the checkpoints, the RATE RECORD step (`rateRecord.ts`, #3683 /
// #3437) records each rate-priced token's exchange rate under every binding
// it has had, once an hour. Off unless RATE_RECORD_ENABLED is also set.
//
// Gated by KEEPER_ENABLED + PRICE_CHECKPOINT_ENABLED. Ships disarmed.

import { decodeEventLog, isAddress, parseAbi, type Abi, type Address, type Hex, type Log, type PublicClient } from 'viem';
import { LenderIntentViewFacetABI, OfferPriceGuardFacetABI, OracleFacetABI, PriceRecordFacetABI, SaleFloorFacetABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, subStepArmed, type KeeperContext } from './keeper';
import { alertDistrusted, describeReport as describeRateRecord, recordRatesOnce, WORK_KIND as RATE_WORK_KIND } from './rateRecord';
import { d1ScanCursors } from './scanCursors';
import { deploymentFloor, enqueueWork, listOpenWorkPage, touchOpenWork } from './db';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline, settledChunkedRead, settledGroupedRead, type BatchResult } from './batchRead';
import { boundedCall } from './passReader';
import { classify, shortErr } from './callErrors';
import { readCutoffMs, priorStageCutoffMs, runIndex, runInTurn } from './runWindow';
import { pagedWalk, walkFrom } from './rotate';
import { StepSender } from './stepSender';
import { snapshotAssets } from './dailyOracleSnapshot';
import { readClient } from './providers';

export const ABI = [...(LenderIntentViewFacetABI as Abi), ...(PriceRecordFacetABI as Abi), ...(SaleFloorFacetABI as Abi), ...(OracleFacetABI as Abi), ...(OfferPriceGuardFacetABI as Abi)] as Abi;

/** Twice an hour: the first run writes the hour, the second retries what it
 *  left. Scheduled FROM this constant (passSchedule.ts). */
export const PASS_CADENCE_SEC = 30 * 60;

/** Assets in one `checkpointHourlyPrices` call. Each new checkpoint is one
 *  storage write plus an oracle read, so this bounds a call's gas. */
export const ASSETS_PER_SEND = 25;

/** Calls per chain per run. With ASSETS_PER_SEND, a run checkpoints up to 100
 *  assets; more are taken first on the next run (the order rotates). */
export const MAX_SENDS_PER_RUN = 4;

export const RECEIPT_TIMEOUT_MS = 30_000;

/** Calls in one multicall of the per-asset reads (two per asset) and of the
 *  per-offer guard reads (one per offer). */
const READ_CHUNK = 100;

/** `LibOfferPriceGuard.Status.NoOffer`: a guard row left behind by an offer
 *  that is gone, which no fill can read. */
const GUARD_STATUS_NO_OFFER = 1;

/** The checkpoint call takes no pause and refuses nothing it is given; these
 *  are named for the sender's contract and never expected. */
const RACES: ReadonlySet<string> = new Set();
const PAUSED_REFUSAL = 'EnforcedPause';

/** One chain's run, as its log line states it. */
export interface CheckpointReport {
  chainId: number;
  /** Why the chain was not worked this run, when it was not. */
  skipped?: string;
  /** The UTC hour index (`timestamp / 3600`) of the block the run read at. */
  hour: number | null;
  /** Assets this run worked: the union of all three readers' assets. */
  tracked: number;
  intentAssets: number;
  /** Open offers the Diamond reports a price-move guard on (#3358), or null
   *  when the guards were not read (`guardNote` says why). */
  guardedOffers: number | null;
  /** Why the open offers' guards were not read, when they were not. */
  guardNote: string | null;
  /** Open offers whose guard read did not come back: `guardedOffers` counts
   *  only the guards confirmed, so these are unknown, not unguarded. */
  guardsUnread: number;
  /** Already checkpointed for the hour when read. */
  alreadyRecorded: number;
  /** Not sent: the oracle price did not read, so the contract would skip it. */
  unpriced: Address[];
  /** Due this run (no checkpoint for the hour and a price that reads). */
  due: number;
  /** Recorded by this run's calls under the hour read. */
  recorded: Address[];
  /** Recorded by this run's calls under a LATER hour (mined after the turn). */
  filedLater: { asset: Address; hour: number }[];
  /** Sent in a call that landed but not recorded by it: another caller wrote
   *  the hour first, or the price stopped reading before the call ran. */
  notRecorded: Address[];
  /** Due but not sent this run (the send budget, the deadline or a stop);
   *  the next run reads them again. */
  deferred: number;
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
}

export interface CheckpointDeps {
  /** The deadline-bound client: chain id, head block, the floor probe. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the cutoff themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  /** Which run this is (`runIndex`): where the asset order starts. */
  visit: number;
  /** The active loans' assets for this chain (the indexer's view). */
  assets: () => Promise<readonly string[]>;
  indexedBalances?: () => Promise<Balance[]>;
  /** The open offers that could carry a guard (the indexer's view). */
  offers: () => Promise<readonly GuardCandidate[]>;
}

/** An open offer whose two legs are both ERC-20, as the indexer names it. */
export interface GuardCandidate {
  offerId: bigint;
  lendingAsset: string;
  /** One asset, or a basket offer's legs (#4537). */
  collateralAssets: readonly string[];
}

export async function runPriceCheckpoint(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'priceCheckpoint', 'PRICE_CHECKPOINT_ENABLED')) return;
  const visit = runIndex(tick, PASS_CADENCE_SEC * 1000);
  const rateRecord = subStepArmed(env, 'priceCheckpoint', 'its rate record step', 'RATE_RECORD_ENABLED');
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  // Chains side by side (runWindow.ts, rule 1): each has its own nonce lane.
  await Promise.all(
    chains.map((chain: ChainConfig) => {
      const checkpoint = async ({ deadlineMs: sendDeadline }: PassTick) => {
        try {
          const plain = readClient(chain.providers);
          const client = deadlineClient(plain, sendDeadline);
          const report = await checkpointOnce(chain.id, chain.diamond as Address, {
            client,
            readClient: plain,
            context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
            sendDeadline,
            visit,
            indexedBalances: async () => {
              const rows = await env.DB.prepare(
                `SELECT b.owner, b.lending_asset AS lendingAsset FROM lending_balance b
                 WHERE b.chain_id = ?1 AND b.balance != '0' AND EXISTS (
                   SELECT 1 FROM auto_lend_slot s WHERE s.chain_id = b.chain_id
                   AND s.owner = b.owner AND s.lending_asset = b.lending_asset AND s.active = 1)`,
              ).bind(chain.id).all<Balance>();
              return (rows.results ?? []).filter(b => isAddress(b.owner) && isAddress(b.lendingAsset));
            },
            assets: () => trackedPairAssets(env, chain.id),
            offers: () => openGuardCandidates(env, chain.id, Math.floor(Date.now() / 1000)),
          });
          console.log(describeReport(report));
        } catch (err) {
          console.error(`[keeper] priceCheckpoint chain=${chain.id} failed: ${shortErr(err)}`);
        }
      };
      const rates = async ({ deadlineMs: sendDeadline }: PassTick) => {
        try {
          const plain = readClient(chain.providers);
          const client = deadlineClient(plain, sendDeadline);
          const diamond = chain.diamond as Address;
          const report = await recordRatesOnce(chain.id, diamond, {
            client,
            readClient: plain,
            context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
            sendDeadline,
            visit,
            floor: deploymentFloor(chain.id),
            cursors: d1ScanCursors(env.KEEPER_DB, chain.id, diamond, 'priceCheckpoint'),
            queue: {
              enqueue: (items) => enqueueWork(env.KEEPER_DB, chain.id, diamond, RATE_WORK_KIND, items),
              open: async (limit) => (await listOpenWorkPage<Record<string, never>>(env.KEEPER_DB, chain.id, diamond, RATE_WORK_KIND, limit)).items.map((i) => i.item),
              touch: (items) => touchOpenWork(env.KEEPER_DB, chain.id, diamond, RATE_WORK_KIND, items),
            },
          });
          console.log(describeRateRecord(report));
          await alertDistrusted(env, report, sendDeadline);
        } catch (err) {
          console.error(`[keeper] priceCheckpoint rateRecord chain=${chain.id} failed: ${shortErr(err)}`);
        }
      };
      // One after the other, on the chain's one nonce lane, sharing the window
      // by turn: slow checkpoints never leave the rate records no time.
      return runInTurn(tick, [
        { works: true, run: checkpoint },
        ...(rateRecord ? [{ works: true, run: rates }] : []),
      ]);
    }),
  );
}

/**
 * The lending and collateral assets of the chain's active loans whose two
 * legs are both ERC-20 (asset type 0), deduplicated, malformed values dropped
 * (and counted) by the same shape rule the daily snapshot applies.
 */
export async function trackedPairAssets(env: Env, chainId: number): Promise<Address[]> {
  const rows = await env.DB.prepare(
    `SELECT lending_asset AS asset FROM loans
       WHERE chain_id = ?1 AND status = 'active' AND asset_type = 0 AND collateral_asset_type = 0
     UNION
     SELECT collateral_asset AS asset FROM loans
       WHERE chain_id = ?1 AND status = 'active' AND asset_type = 0 AND collateral_asset_type = 0
     UNION
     -- A basket loan's collateral is in its legs (#4537).
     SELECT g.asset AS asset FROM collateral_legs g
       JOIN loans l ON l.chain_id = g.chain_id AND l.loan_id = g.holder_id
       WHERE g.chain_id = ?1 AND g.holder_kind = 'loan' AND l.status = 'active' AND l.asset_type = 0`,
  )
    .bind(chainId)
    .all<{ asset: string }>();
  return snapshotAssets((rows.results ?? []).map((r) => r.asset), chainId, 'priceCheckpoint');
}

/**
 * The chain's open offers whose two legs are both ERC-20 and that have not
 * expired: the only offers a price-move guard can be set on and a fill can
 * still read. A stub row (details not yet fetched) is left out, since its
 * assets are placeholders; the next run reads it once the indexer has them.
 */
export async function openGuardCandidates(env: Env, chainId: number, nowSec: number): Promise<GuardCandidate[]> {
  const rows = await env.DB.prepare(
    `SELECT o.offer_id, o.lending_asset, COALESCE(g.asset, o.collateral_asset) AS collateral_asset
       FROM offers o
       LEFT JOIN collateral_legs g
         ON g.chain_id = o.chain_id AND g.holder_kind = 'offer' AND g.holder_id = o.offer_id
       WHERE o.chain_id = ?1 AND o.status = 'active' AND o.is_stub = 0
         AND o.asset_type = 0 AND o.collateral_asset_type = 0
         AND (o.expires_at = 0 OR o.expires_at > ?2)`,
  )
    .bind(chainId, nowSec)
    .all<{ offer_id: number | string; lending_asset: string; collateral_asset: string }>();
  // One row per leg for a basket offer, one row for every other.
  const byOffer = new Map<string, { offerId: bigint; lendingAsset: string; collateralAssets: string[] }>();
  for (const r of rows.results ?? []) {
    const key = String(r.offer_id);
    const held = byOffer.get(key);
    if (held !== undefined) held.collateralAssets.push(r.collateral_asset);
    else byOffer.set(key, { offerId: BigInt(r.offer_id), lendingAsset: r.lending_asset, collateralAssets: [r.collateral_asset] });
  }
  return [...byOffer.values()];
}

/** Whether a `getOfferPriceGuard` result is a guard a fill reads: a limit is
 *  set and the offer is still there. Pure. */
export function isGuarded(read: BatchResult | undefined): boolean | undefined {
  if (read?.status !== 'success') return undefined;
  const v = read.result as { maxMoveBps: number | bigint; status: number | bigint };
  return Number(v.maxMoveBps) !== 0 && Number(v.status) !== GUARD_STATUS_NO_OFFER;
}

/** The run's one line for a chain. */
export function describeReport(r: CheckpointReport): string {
  const head = `[keeper] priceCheckpoint chain=${r.chainId}`;
  const unread = r.unread.size > 0 ? ` unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}` : '';
  if (r.skipped) return `${head}: not worked this run: ${r.skipped}${unread}`;
  const parts = [
    head,
    `hour=${r.hour ?? 'unread'}`,
    `tracked=${r.tracked}`,
    ...(r.intentAssets ? [`auto-lend-assets=${r.intentAssets}`] : []),
    r.guardedOffers === null
      ? `guarded-offers=unread (${r.guardNote ?? 'not read'})`
      : `guarded-offers=${r.guardedOffers}${r.guardsUnread > 0 ? ` (+${r.guardsUnread} unread)` : ''}`,
    `already=${r.alreadyRecorded}`,
    `due=${r.due}`,
    `recorded=${r.recorded.length}`,
    ...(r.filedLater.length > 0 ? [`filed-next-hour=${r.filedLater.map((f) => `${f.asset}@${f.hour}`).join(',')}`] : []),
    ...(r.notRecorded.length > 0 ? [`sent-not-recorded=${r.notRecorded.join(',')}`] : []),
    ...(r.unpriced.length > 0 ? [`no-price=${r.unpriced.join(',')}`] : []),
    ...(r.deferred > 0 ? [`deferred=${r.deferred} (taken first next run)`] : []),
    ...(r.refused.size > 0 ? [`refused=${[...r.refused].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(unread ? [unread.trim()] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ];
  return parts.join(' ');
}

/** The oracle reading scaled to 1e18, the way the contract scales it before
 *  storing; 0 when the contract would treat it as unreadable. Pure. */
export function price1e18(price: bigint, decimals: number): bigint {
  if (price === 0n) return 0n;
  return decimals <= 18 ? price * 10n ** BigInt(18 - decimals) : price / 10n ** BigInt(decimals - 18);
}

/** What one asset's two reads say: `recorded` (a checkpoint exists for the
 *  hour), `due`, `unpriced`, or `undefined` when the checkpoint read did not
 *  come back. Pure. */
export function assetState(checkpoint: BatchResult | undefined, price: BatchResult | undefined): 'recorded' | 'due' | 'unpriced' | undefined {
  if (checkpoint?.status !== 'success') return undefined;
  if ((checkpoint.result as bigint) !== 0n) return 'recorded';
  if (price?.status !== 'success') return 'unpriced';
  const [p, d] = price.result as readonly [bigint, number];
  return price1e18(p, Number(d)) === 0n ? 'unpriced' : 'due';
}

/** The assets a landed call recorded, from its `HourlyPriceCheckpointed`
 *  events emitted by `diamond`, with the hour each was filed under. Pure. */
export function recordedBy(diamond: Address, logs: readonly Log[]): { asset: Address; hour: number }[] {
  const out: { asset: Address; hour: number }[] = [];
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    let ev;
    try {
      ev = decodeEventLog({ abi: ABI, data: log.data as Hex, topics: log.topics as [Hex, ...Hex[]] });
    } catch {
      continue; // not an event this ABI names, so not a checkpoint
    }
    if (ev.eventName !== 'HourlyPriceCheckpointed') continue;
    const args = ev.args as unknown as { asset: Address; hourIndex: bigint };
    out.push({ asset: args.asset.toLowerCase() as Address, hour: Number(args.hourIndex) });
  }
  return out;
}

/** One chain's run. Exported for tests. */
export async function checkpointOnce(chainId: number, diamond: Address, deps: CheckpointDeps): Promise<CheckpointReport> {
  const sender = new StepSender(
    {
      pass: 'priceCheckpoint',
      abi: ABI,
      maxSends: MAX_SENDS_PER_RUN,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: RACES,
      pausedRefusal: PAUSED_REFUSAL,
      describe: (s) => `asset batch ${s}`,
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: CheckpointReport = {
    chainId,
    hour: null,
    tracked: 0,
    intentAssets: 0,
    guardedOffers: null,
    guardNote: null,
    guardsUnread: 0,
    alreadyRecorded: 0,
    unpriced: [],
    due: 0,
    recorded: [],
    filedLater: [],
    notRecorded: [],
    deferred: 0,
    refused: sender.refused,
    unread: sender.unread,
    stopped: null,
  };
  // The per-asset reads stop by the read cutoff, which reserves the sends'
  // time; the probes before them a stage reserve earlier (runWindow.ts, rule 3).
  const readCutoff = readCutoffMs(deps.sendDeadline);
  const probeCutoff = priorStageCutoffMs(readCutoff);
  // The chain id and the two sources' reads come a stage before the probes.
  const sourceCutoff = priorStageCutoffMs(probeCutoff);

  // The RPC must answer for this chain: a deterministic deployment can put a
  // Diamond at the same address on another chain.
  let served: number;
  try {
    served = await boundedCall(sourceCutoff, 'the chain id', () => deps.client.getChainId());
  } catch (err) {
    return { ...report, skipped: err instanceof PastRunDeadline ? 'the run deadline passed during its first reads' : `the RPC's chain id could not be read (${shortErr(err)})` };
  }
  if (served !== chainId) return { ...report, skipped: `the RPC configured for chain ${chainId} serves chain ${served}` };

  // The two indexed sources' candidates, each read on its own and by its own cutoff,
  // a stage ahead of the probes: a source that stalls or fails leaves the
  // other's assets worked, and is named in the run line.
  const [loanRead, offerRead] = await Promise.allSettled([
    boundedCall(sourceCutoff, "the active loans' assets", deps.assets),
    boundedCall(sourceCutoff, 'the open offers', deps.offers),
  ]);
  const why = (r: PromiseRejectedResult) => (r.reason instanceof PastRunDeadline ? 'still in flight at its cutoff' : shortErr(r.reason));
  const loanAssets = loanRead.status === 'fulfilled' ? snapshotAssets(loanRead.value, chainId, 'priceCheckpoint') : [];
  const loanFailure = loanRead.status === 'rejected' ? `the active loans' assets could not be read from the indexer (${why(loanRead)})` : null;
  const candidates = offerRead.status === 'fulfilled' ? offerRead.value : [];
  if (offerRead.status === 'rejected') report.guardNote = `the open offers could not be read from the indexer (${why(offerRead)})`;
  if (loanFailure) sender.noteUnread('loan assets', loanFailure);

  // Whether this Diamond carries the #3359 floor.
  try {
    await boundedCall(probeCutoff, 'the sale floor settings', () =>
      deps.client.readContract({ address: diamond, abi: ABI, functionName: 'getSaleFloorConfig' }),
    );
  } catch (err) {
    if (err instanceof PastRunDeadline) return { ...report, skipped: 'the run deadline passed during its first reads' };
    const c = classify(err);
    return {
      ...report,
      skipped:
        'refused' in c
          ? `this Diamond does not answer getSaleFloorConfig (${c.refused}), so it does not carry the #3359 sale floor and has no checkpoints to write`
          : `the sale floor settings could not be read (${c.unread})`,
    };
  }

  // The hour the contract would file under, from the head block.
  let block: { number: bigint | null; timestamp: bigint };
  try {
    block = await boundedCall(probeCutoff, 'the head block', () => deps.client.getBlock());
  } catch (err) {
    return { ...report, skipped: err instanceof PastRunDeadline ? 'the run deadline passed during its first reads' : `the head block could not be read (${shortErr(err)})` };
  }
  const hour = Number(block.timestamp / 3600n);
  report.hour = hour;

  // Which open offers carry a guard, at the run's block. A Diamond from before
  // #3358 is told apart from an unread guard by one probe (offer 0 never
  // exists, and the view answers it with no guard).
  const [guardAssets, intentAssets] = await Promise.all([
    candidates.length > 0 ? readGuardAssets(diamond, deps, candidates, chainId, block.number, probeCutoff, report) : [],
    readIntentAssets(diamond, deps, block.number, block.timestamp, probeCutoff, report),
  ]);
  report.intentAssets = intentAssets.length;
  if (loanAssets.length === 0 && candidates.length === 0 && intentAssets.length === 0) {
    if (report.unread.has('auto-lend')) return { ...report, skipped: 'no indexed candidates and Auto-lend discovery incomplete' };
    if (loanFailure) return { ...report, skipped: loanFailure };
    if (report.guardNote) return { ...report, skipped: report.guardNote };
    return { ...report, guardedOffers: 0, skipped: 'no funded guarded Auto-lend rule, active loan or open offer with two ERC-20 legs, so nothing reads a checkpoint' };
  }
  if (offerRead.status === 'fulfilled' && candidates.length === 0) report.guardedOffers = 0;

  const assets = snapshotAssets([...loanAssets, ...guardAssets, ...intentAssets], chainId, 'priceCheckpoint');
  report.tracked = assets.length;
  if (assets.length === 0) {
    return {
      ...report,
      skipped: report.unread.has('auto-lend') ? 'no confirmed candidates and Auto-lend discovery incomplete' :
        report.guardedOffers === null
          ? `no active loan with two ERC-20 legs, and the open offers' guards were not read (${report.guardNote})`
          : report.guardsUnread > 0
            ? `no active loan with two ERC-20 legs and no guard confirmed on the open offers read, but the guards of ${report.guardsUnread} open offer(s) were not read, so whether any of them needs a checkpoint is unknown this run`
            : 'no active ERC-20 loan, guarded offer or funded guarded Auto-lend rule',
    };
  }

  const reads = await settledGroupedRead(
    deps.readClient,
    assets,
    READ_CHUNK,
    (asset) => [
      { address: diamond, abi: ABI, functionName: 'getHourlyPriceCheckpoint', args: [asset, BigInt(hour)] },
      { address: diamond, abi: ABI, functionName: 'getAssetPrice', args: [asset] },
    ],
    'priceCheckpoint assets',
    readCutoff,
    deps.visit,
    block.number ?? undefined,
  );
  const due: Address[] = [];
  let unreadAssets = 0;
  for (const asset of assets) {
    const [cp, price] = reads.get(asset) ?? [];
    const state = assetState(cp, price);
    if (state === undefined) unreadAssets += 1;
    else if (state === 'recorded') report.alreadyRecorded += 1;
    else if (state === 'unpriced') report.unpriced.push(asset);
    else due.push(asset);
  }
  if (unreadAssets > 0) sender.noteUnread('assets', `the hour's checkpoint of ${unreadAssets} asset(s)`);
  report.due = due.length;

  // Rotated by run, so a budget-capped run leaves a different tail each time.
  const ordered = walkFrom(due, deps.visit);
  const batches: Address[][] = [];
  for (let i = 0; i < ordered.length; i += ASSETS_PER_SEND) batches.push(ordered.slice(i, i + ASSETS_PER_SEND));
  for (const [i, batch] of batches.entries()) {
    if (sender.stopped || i >= MAX_SENDS_PER_RUN) {
      report.deferred += batch.length;
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const res = await sender.call('checkpoint', String(i + 1), 'checkpointHourlyPrices', [batch]);
    if (res === 'skipped') report.deferred += batch.length;
    if (res !== 'landed') continue;
    const filedHour = new Map(recordedBy(diamond, (sender.receipt?.logs ?? []) as Log[]).map((g) => [g.asset, g.hour]));
    for (const asset of batch) {
      const filed = filedHour.get(asset.toLowerCase() as Address);
      if (filed === undefined) report.notRecorded.push(asset);
      else if (filed === hour) report.recorded.push(asset);
      else report.filedLater.push({ asset, hour: filed });
    }
  }
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}

/**
 * Both assets of every candidate offer the Diamond reports a guard on, read
 * at `blockNumber`. Sets `report.guardedOffers`, or leaves it null with
 * `report.guardNote` saying why the guards were not read. An offer whose
 * guard did not come back is counted in the run line and its assets are not
 * nominated this run; the next run reads it again.
 */
async function readGuardAssets(
  diamond: Address,
  deps: CheckpointDeps,
  candidates: readonly GuardCandidate[],
  chainId: number,
  blockNumber: bigint | null,
  cutoff: number,
  report: CheckpointReport,
): Promise<string[]> {
  try {
    await boundedCall(cutoff, 'the price-move guard', () =>
      deps.client.readContract({ address: diamond, abi: ABI, functionName: 'getOfferPriceGuard', args: [0n] }),
    );
  } catch (err) {
    if (err instanceof PastRunDeadline) {
      report.guardNote = 'the run deadline passed before the guards were read';
      return [];
    }
    const c = classify(err);
    report.guardNote =
      'refused' in c
        ? `this Diamond does not answer getOfferPriceGuard (${c.refused}), so it carries no #3358 price-move guard`
        : `the price-move guard could not be probed (${c.unread})`;
    return [];
  }
  const reads = await settledGroupedRead(
    deps.readClient,
    candidates,
    READ_CHUNK,
    (o) => [{ address: diamond, abi: ABI, functionName: 'getOfferPriceGuard', args: [o.offerId] }],
    `priceCheckpoint guards chain=${chainId}`,
    cutoff,
    deps.visit,
    blockNumber ?? undefined,
  );
  const out: string[] = [];
  let guarded = 0;
  let unread = 0;
  for (const o of candidates) {
    const g = isGuarded(reads.get(o)?.[0]);
    if (g === undefined) unread += 1;
    else if (g) {
      guarded += 1;
      out.push(o.lendingAsset);
      // #4537: a basket offer's single collateral field is empty (its legs
      // live in their own record), so there is no single asset to checkpoint.
      for (const a of o.collateralAssets) if (!/^0x0{40}$/i.test(a)) out.push(a);
    }
  }
  report.guardedOffers = guarded;
  report.guardsUnread = unread;
  if (unread > 0) report.unread.set('guards', `the guard of ${unread} open offer(s)`);
  return out;
}


type Balance = { owner: Address; lendingAsset: Address };
type Slot = Balance & { collateralAsset: Address; slot: number; couldFill: bigint;
  minFillAmount: bigint; livePrincipal: bigint; maxExposure: bigint; lendUntil: bigint;
};

/** Scan the funded registry first. The index can also nominate balances
 * below all active minimums. Verify those balances on-chain. Pin the count, pages, slots and guard to the same block
 * because a funding change can swap the last registry entry into a hole.
 * Keep confirmed pairs even when another page or an individual read fails. */
async function readIntentAssets(
  diamond: Address, deps: CheckpointDeps, blockNumber: bigint | null,
  timestamp: bigint, cutoff: number, report: CheckpointReport,
): Promise<Address[]> {
  const found = new Set<Address>();
  const incomplete = (reason: string) => report.unread.set('auto-lend', reason);
  if (blockNumber === null) {
    incomplete('no block number');
    return [];
  }
  const page = (offset: bigint, limit: bigint) => boundedCall(cutoff, 'funded balances', () =>
    deps.readClient.readContract({
      address: diamond, abi: ABI, functionName: 'getFundedBalances', args: [offset, limit], blockNumber,
    }) as Promise<readonly [Balance[], bigint]>,
  );
  const seen = new Set<string>();
  const keyOf = (b: Balance) => (b.owner + b.lendingAsset).toLowerCase();
  const scan = async (balances: Balance[]) => {
    const slots = await settledChunkedRead(
      deps.readClient, balances, 10,
      (b) => ({ address: diamond, abi: ABI, functionName: 'getOwnerAssetSlots', args: [b.owner, b.lendingAsset] }),
      'priceCheckpoint Auto-lend slots', cutoff, deps.visit, blockNumber,
    );
    const candidates: Slot[] = [];
    for (const read of slots.values()) {
      if (read.status !== 'success') {
        incomplete('some funded balances could not be read');
        continue;
      }
      for (const slot of read.result as Slot[]) {
        // Both sources require a positive balance. A partial
        // draw can put it below the minimum until the next deposit. Keep
        // both preceding hours ready for slots with room for a full minimum.
        const canResume = slot.minFillAmount > 0n &&
          slot.maxExposure >= slot.livePrincipal + slot.minFillAmount &&
          (slot.lendUntil === 0n || slot.lendUntil >= timestamp + 86400n);
        if ((slot.couldFill > 0n || canResume) &&
            !(found.has(slot.lendingAsset) && found.has(slot.collateralAsset))) candidates.push(slot);
      }
    }
    // Off is per slot. Only one enabled slot per pair is needed, so try
    // one representative per pair at a time before checking alternatives.
    const pairs = new Map<string, Slot[]>();
    for (const slot of candidates) {
      const key = slot.lendingAsset + slot.collateralAsset;
      const group = pairs.get(key) ?? [];
      group.push(slot);
      pairs.set(key, group);
    }
    while (pairs.size) {
      if (Date.now() >= cutoff) {
        incomplete('calm checks reached their cutoff');
        break;
      }
      const next = [...pairs.values()].map((group) => group.pop()!);
      const guards = await settledChunkedRead(
        deps.readClient, next, 6,
        (s) => ({ address: diamond, abi: ABI, functionName: 'intentCalmStatus', args: [s.owner, s.lendingAsset, s.collateralAsset, s.slot] }),
        'priceCheckpoint Auto-lend guards', cutoff, deps.visit, blockNumber,
      );
      for (const [s, guard] of guards) {
        const key = s.lendingAsset + s.collateralAsset;
        if (guard.status !== 'success') incomplete('some calm checks could not be read');
        else if (guard.result !== 0) {
          found.add(s.lendingAsset);
          found.add(s.collateralAsset);
          pairs.delete(key);
        }
        if (!pairs.get(key)?.length) pairs.delete(key);
      }
    }
  };
  try {
    const [, total] = await page(0n, 0n);
    for (const { cursor, limit } of pagedWalk(total, 40n, deps.visit)) {
      if (Date.now() >= cutoff) {
        incomplete('registry scan reached its cutoff');
        break;
      }
      const [balances] = await page(cursor, limit);
      balances.forEach(b => seen.add(keyOf(b)));
      await scan(balances);
    }
  } catch (err) {
    incomplete(shortErr(err));
  }
  if (deps.indexedBalances) {
    try {
      const rows = await boundedCall(cutoff, 'indexed lending balances', deps.indexedBalances);
      const extra = rows.filter(b => !seen.has(keyOf(b)));
      const abi = parseAbi(['function getLendingBalance(address,address) view returns (uint256)']);
      const balances = await settledChunkedRead(
        deps.readClient, extra, 20,
        b => ({ address: diamond, abi, functionName: 'getLendingBalance', args: [b.owner, b.lendingAsset] }),
        'priceCheckpoint balance verification', cutoff, deps.visit, blockNumber,
      );
      const verified: Balance[] = [];
      for (const [b, read] of balances) {
        if (read.status !== 'success') incomplete('some indexed balances could not be verified');
        else if (typeof read.result === 'bigint' && read.result > 0n) verified.push(b);
      }
      if (verified.length) await scan(verified);
    } catch (err) {
      incomplete(shortErr(err));
    }
  }
  return [...found];
}
