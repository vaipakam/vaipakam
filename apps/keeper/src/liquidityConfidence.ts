/**
 * apps/keeper — the confidence-tier pass (#4083,
 * docs/DesignsAndPlans/OnChainConfidenceTierDesign.md).
 *
 * An asset's confidence tier is earned on the chain (`ConfidenceTierFacet`):
 * readings that anyone may record, hourly verdicts, steps that anyone may
 * call. This pass, every minute, for each asset it covers (the collateral of
 * active loans and of open offers, and any asset named in
 * `CONFIDENCE_EXTRA_ASSETS`), does what `tierEvidence.ts` sets out:
 *   - records one reading an hour, at a minute drawn at random for that
 *     hour, and calls any step the chain says is due
 *     (`CONFIDENCE_READING_ENABLED`, shipped off);
 *   - asks the platform's own sale routes (0x / 1inch, through the same
 *     machinery the liquidator uses) what a sale of each tier's test size
 *     would net, and outside market data (DeFiLlama, CoinGecko, each behind
 *     its own switch and key) at the top, and holds the asset below its
 *     confidence tier where they clear less, with the reason
 *     (`LIQUIDITY_TIER_ENABLED`, shipped off). The hold lapses on chain
 *     after the confidence age; the pass renews or releases it.
 * Readings run while the platform is paused and before launch (PRC-529).
 * Every send also needs the keeper to sign (`KEEPER_ENABLED` and
 * `KEEPER_PRIVATE_KEY`). Each step is stated with its evidence either way.
 *
 * Alert (#4075, `tierAlert.ts`): behind its own `LIQUIDITY_TIER_ALERT_ENABLED`
 * (shipped off), the pass tells the ops chat when an asset's confidence cap on
 * chain changes, and when a hold or its release stays unlanded for longer than
 * the pass needs to close the gap. Read-only.
 */

import {
  erc20Abi,
  type Abi,
  type Address,
  type PublicClient,
} from 'viem';
import {
  ConfigFacetABI,
  ConfidenceTierFacetABI,
  OracleFacetABI,
  MetricsFacetABI,
  LoanFacetABI,
} from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import type { PassTick } from './passSchedule';
import { reportSendError } from './submissionQueue';
import { readCutoffMs, runIndex, RUN_DEADLINE_MARGIN_MS } from './runWindow';
import { pagedWalk, rotate } from './rotate';
import { getChainConfigs } from './env';
import { gateOf, openingHead, sendChecked, withAttempt, type Attemptable } from './attempt';
import { buildKeeperContext, describeFlagValue, isKeeperEnabled, type KeeperContext } from './keeper';
import {
  orchestrateServerQuotes,
  readKeeperRouteStanding,
  type RosterStanding,
} from './serverQuotes';
import { batchedRead } from './batchRead';
import { boundedCall } from './passReader';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { describePostures, MARKET_DATA_SETTINGS, sourcePostures } from './marketDataSources';
import {
  holdDecision,
  MAX_TIER,
  measuredStep,
  readingDue,
  stepDue,
  toConfidenceView,
  type ConfidenceView,
} from './tierEvidence';
import { d1TierAlertDeps, runTierAlert, tierAlertArmed, type AlertContext, type TierObservation } from './tierAlert';
import { OPS_POST_TIMEOUT_MS } from './opsAlert';
import {
  holdingSources,
  newSourceTally,
  OUTSIDE_TIER_SOURCES,
  readOutsideSources,
  recordSourceAnswers,
  tallyReadings,
  type SourceTally,
} from './outsideTierSources';
import { readClient } from './providers';

/** ConfigFacet hosts `getDepthTierConfigBundle` / `getPaaAssets`;
 *  ConfidenceTierFacet the tier's reads and steps; OracleFacet
 *  `getAssetPrice`; MetricsFacet `getActiveLoansCount` /
 *  `getActiveLoansPaginated`; LoanFacet `getLoanDetails`. Merge so viem
 *  resolves every selector. */
const RELAY_ABI: Abi = [
  ...(ConfigFacetABI as Abi),
  ...(ConfidenceTierFacetABI as Abi),
  ...(OracleFacetABI as Abi),
  ...(MetricsFacetABI as Abi),
  ...(LoanFacetABI as Abi),
];

/** Pagination size for `getActiveLoansPaginated`. */
const SCAN_PAGE = 200n;

/** Hard cap on distinct collateral assets re-evaluated per tick — a
 *  busy book shouldn't burn the whole aggregator-quote budget. */
const MAX_ASSETS_PER_TICK = 24;
/**
 * Loan details per `aggregate3`.
 *
 * Sized to MAX_ASSETS_PER_TICK rather than the other passes' 100 (Codex #1993
 * r1). Every loan contributes at most one distinct asset, so a chunk of N can
 * overshoot the cap by at most N-1 decoded loan structs — and decoding is the
 * CPU this issue is about, not the round-trip. At 100 a book whose first 24
 * loans all carry different collateral decoded 76 structs the old sequential
 * loop never touched, which is a CPU regression in exactly the diverse-book
 * case the cap exists for.
 *
 * Not shrunk further to the exact remaining count: that degenerates toward
 * one read per request precisely when the walk is nearly done, trading the
 * whole point of the batching for the last few assets. At this size a 50-loan
 * chain costs 3 subrequests instead of 50, and never decodes more than 23
 * structs past the cap.
 */
const DETAIL_CHUNK = MAX_ASSETS_PER_TICK;
/** Hard cap on submissions (readings, steps, holds) per chain per tick. */
const MAX_SUBMITS_PER_TICK = 8;

/** `LibVaipakam.AssetType.ERC20` / `LoanStatus.Active`. */
const ASSET_TYPE_ERC20 = 0;
const LOAN_STATUS_ACTIVE = 0;
const BPS = 10_000n;

/** A whole-number setting within [min, max]; anything else reads as the
 *  default. The bounds keep the rule's approved figures as the weakest a
 *  deployment can set: a time at depth can be lengthened, never shortened. */
function boundedSetting(v: string | undefined, dflt: number, min: number, max: number): number {
  if (v === undefined || v.trim() === '') return dflt;
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : dflt;
}

/** How far into its minute a run may start (rule 2). */
export function jitterSec(env: Env): number {
  return boundedSetting(env.LIQ_CONFIDENCE_JITTER_SECONDS, 20, 5, 40);
}

/**
 * Read the on-chain depth-tier config + the rule's settings.
 * Returns `null` if the bundle can't be read (facet not cut on this
 * chain yet, RPC error, …) — the relay then skips the chain.
 */
async function loadConfig(
  client: PublicClient,
  diamond: Address,
): Promise<
  | {
      slippageBps: bigint;
      /** `depthTieredLtvEnabled`: whether the opening cap reads the tier. */
      tieredTermsOn: boolean;
      sizesPad: readonly [bigint, bigint, bigint, bigint]; // floor, t1, t2, t3
    }
  | null
> {
  let bundle: readonly unknown[];
  try {
    bundle = (await client.readContract({
      address: diamond,
      abi: RELAY_ABI,
      functionName: 'getDepthTierConfigBundle',
    })) as readonly unknown[];
  } catch {
    return null;
  }
  // (depthTieredLtvEnabled[0], liquiditySlippageBps[1], twapWindowSec[2],
  //  twapConsistencyBps[3], floorSizePad[4], tier1SizePad[5],
  //  tier2SizePad[6], tier3SizePad[7], tier1MaxInitLtvBps[8], …)
  const slippageBps = BigInt(bundle[1] as bigint);
  const floorSizePad = BigInt(bundle[4] as bigint);
  const tier1SizePad = BigInt(bundle[5] as bigint);
  const tier2SizePad = BigInt(bundle[6] as bigint);
  const tier3SizePad = BigInt(bundle[7] as bigint);
  if (slippageBps === 0n || floorSizePad === 0n) return null; // sanity
  return {
    slippageBps,
    tieredTermsOn: Boolean(bundle[0]),
    sizesPad: [floorSizePad, tier1SizePad, tier2SizePad, tier3SizePad],
  };
}

/** Distinct ERC-20 collateral assets across the Active loans on this chain
 *  (deduped, capped at MAX_ASSETS_PER_TICK), walked from a loan that moves
 *  each run and stopped at `stopAtMs` (#2572 r8, `runWindow.ts` rules 2 and 3).
 *
 *  Each page's loans are read for their assets before the next page, so a
 *  run the cutoff stops partway still evaluates the assets it found, and the
 *  moving start reaches the rest of the book on later runs. The same start
 *  also moves which assets the cap admits: from loan 0 every run, an asset
 *  first held only past the cap's reach was never evaluated at all. */
export async function activeCollateralAssets(
  client: PublicClient,
  diamond: Address,
  run = 0,
  stopAtMs: number = Number.POSITIVE_INFINITY,
): Promise<{ assets: Address[]; cutShort: boolean }> {
  let total: bigint;
  try {
    total = (await client.readContract({
      address: diamond,
      abi: RELAY_ABI,
      functionName: 'getActiveLoansCount',
    })) as bigint;
  } catch {
    return { assets: [], cutShort: false };
  }
  if (total === 0n) return { assets: [], cutShort: false };

  const seen = new Set<string>();
  const out: Address[] = [];
  let cutShort = false;
  for (const { cursor, limit } of pagedWalk(total, SCAN_PAGE, run)) {
    if (out.length >= MAX_ASSETS_PER_TICK) break;
    if (Date.now() >= stopAtMs) {
      cutShort = true;
      break;
    }
    let ids: readonly bigint[];
    try {
      // eslint-disable-next-line no-await-in-loop
      ids = (await client.readContract({
        address: diamond,
        abi: RELAY_ABI,
        functionName: 'getActiveLoansPaginated',
        args: [cursor, limit],
      })) as readonly bigint[];
    } catch {
      break;
    }
    if (ids.length === 0) continue;
    // eslint-disable-next-line no-await-in-loop
    if (await collectPageAssets(client, diamond, ids, stopAtMs, seen, out)) {
      cutShort = true;
      break;
    }
  }
  return { assets: out, cutShort };
}

/** Add the distinct ERC-20 collateral assets of `ids` to `out`, stopping at
 *  MAX_ASSETS_PER_TICK. Returns true when `stopAtMs` cut it short. */
async function collectPageAssets(
  client: PublicClient,
  diamond: Address,
  ids: readonly bigint[],
  stopAtMs: number,
  seen: Set<string>,
  out: Address[],
): Promise<boolean> {
  // BATCHED, but still chunk-by-chunk so the MAX_ASSETS_PER_TICK cap can
  // short-circuit (#1896).
  //
  // This was one `getLoanDetails` per active loan, sequentially — 50 per chain
  // against the fixture, and one subrequest each against a 50-per-invocation
  // ceiling, all of it to answer a question about DISTINCT collateral assets
  // that a handful of loans usually settles. The per-selector attribution put
  // this pass at 428 requests per tick with 1% of them on a transaction path.
  //
  // Reading every id in one batch would be simpler but would discard the cap:
  // the original stopped as soon as it had MAX_ASSETS_PER_TICK distinct assets,
  // and on a chain with thousands of active loans an unbounded batch trades one
  // problem for another. Chunking keeps both properties — one subrequest per
  // DETAIL_CHUNK loans, and the walk still stops at the cap.
  for (let i = 0; i < ids.length && out.length < MAX_ASSETS_PER_TICK; i += DETAIL_CHUNK) {
    if (Date.now() >= stopAtMs) return true;
    const chunk = ids.slice(i, i + DETAIL_CHUNK);
    // eslint-disable-next-line no-await-in-loop
    const results = await batchedRead(
      client as never,
      chunk.map((id) => ({
        address: diamond,
        abi: RELAY_ABI,
        functionName: 'getLoanDetails' as const,
        args: [id] as const,
      })),
      `liq-confidence getLoanDetails ${i}/${ids.length}`,
    );
    for (const r of results) {
      if (out.length >= MAX_ASSETS_PER_TICK) break;
      // Per-loan failure isolation, unchanged: the old code's `catch` skipped
      // the loan and continued, and a failed batch entry does the same.
      if (!r || r.status !== 'success') continue;
      const loan = r.result as {
        collateralAsset: Address;
        collateralAssetType: number;
        status: number;
      };
      if (loan.status !== LOAN_STATUS_ACTIVE) continue;
      if (loan.collateralAssetType !== ASSET_TYPE_ERC20) continue;
      const key = loan.collateralAsset.toLowerCase();
      if (key === '0x0000000000000000000000000000000000000000') continue;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(loan.collateralAsset);
    }
  }
  return false;
}

/**
 * Per-chain, per-tick memo for `decimals()` — and ONLY `decimals()`.
 *
 * The repetition this removes: `tokenDecimals` is called once for the
 * collateral asset and then once per PAA quote token, for EVERY asset under
 * evaluation, so with A assets and Q quote tokens it is A·Q reads of a value
 * that is immutable for the life of the contract. The attribution run had one
 * token's `decimals()` read 26 times in a single tick.
 *
 * `getAssetPrice` was memoised here too and is NOT any more (Codex #1993 r1).
 * It reads Chainlink `latestRoundData()` — live, not a block snapshot — and a
 * keeper tick is not atomic: evaluating up to MAX_ASSETS_PER_TICK assets means
 * dozens of sequential aggregator HTTP round-trips, during which a feed round
 * can advance. Reusing an early asset's quote-token price against a later
 * asset's live aggregator response computes slippage across two different
 * market instants. That matters here because a hold is sent at once, so one
 * stale price can hold an asset's tier down — and the tier governs LTV. The pre-existing code already carries a smaller
 * version of this window within a single asset's own quote loop; widening it
 * across every asset in the tick is what made it worth refusing. Roughly 72
 * requests per tick are given back for it, and that is the right trade.
 *
 * SCOPED PER CHAIN, deliberately. The same address is a different token on a
 * different chain. The memo is created inside `runRelayForChain` and dies with
 * it.
 *
 * ONLY SUCCESSES ARE CACHED. `tokenDecimals` falls back to 18 when it cannot
 * read, and a remembered 18 for a 6-decimal token would silently skew every
 * slippage figure computed from it for the rest of the tick. A failed read
 * stays uncached and is retried on next use, exactly as before.
 */
interface TickCache {
  decimals: Map<string, number>;
}

function newTickCache(): TickCache {
  return { decimals: new Map() };
}

/** Best-effort `(price, feedDecimals)` from the diamond's `getAssetPrice`
 *  (reverts on stale/missing feed → returns null). */
async function getAssetPadPrice(
  client: PublicClient,
  diamond: Address,
  asset: Address,
): Promise<{ price: bigint; feedDec: number } | null> {
  try {
    const r = (await client.readContract({
      address: diamond,
      abi: RELAY_ABI,
      functionName: 'getAssetPrice',
      args: [asset],
    })) as readonly [bigint, number];
    if (r[0] === 0n) return null;
    return { price: BigInt(r[0]), feedDec: Number(r[1]) };
  } catch {
    return null;
  }
}

/** Best-effort ERC-20 decimals — falls back to 18. */
async function tokenDecimals(
  client: PublicClient,
  token: Address,
  cache?: TickCache,
): Promise<number> {
  const key = token.toLowerCase();
  const hit = cache?.decimals.get(key);
  if (hit !== undefined) return hit;
  try {
    const d = (await client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'decimals',
    })) as number;
    // The out-of-range branch falls back to 18 WITHOUT caching: the read
    // succeeded but answered something this code does not trust, and caching a
    // distrusted value would make it the tick's answer everywhere.
    if (!Number.isFinite(d) || d < 0 || d > 36) return 18;
    cache?.decimals.set(key, Number(d));
    return Number(d);
  } catch {
    return 18;
  }
}

/** PAD value (× 1e6) of `amount` base units of a token priced at
 *  `(padPrice, feedDec)` with `tokenDec` decimals — mirrors the
 *  on-chain `mulDiv(amount, padPrice·1e6, 10**(feedDec+tokenDec))`. */
function padValueScaled(
  amount: bigint,
  padPrice: bigint,
  feedDec: number,
  tokenDec: number,
): bigint {
  const denom = 10n ** BigInt(feedDec + tokenDec);
  return (amount * padPrice * 1_000_000n) / denom;
}

/** asset base units worth `sizePad` (PAD × 1e6) — inverse of
 *  {padValueScaled}: `sizePad·10**(feedDec+tokenDec) / (padPrice·1e6)`. */
function baseUnitsForSizePad(
  sizePad: bigint,
  padPrice: bigint,
  feedDec: number,
  tokenDec: number,
): bigint {
  const num = sizePad * 10n ** BigInt(feedDec + tokenDec);
  return num / (padPrice * 1_000_000n);
}

/** What a send is made with. */
type SendContext = Attemptable & Pick<KeeperContext, 'notAfterMs'>;

/** One asset's tier record. */
async function readConfidenceView(client: PublicClient, diamond: Address, asset: Address): Promise<ConfidenceView> {
  return toConfidenceView(
    (await client.readContract({
      address: diamond,
      abi: RELAY_ABI,
      functionName: 'getConfidenceTier',
      args: [asset],
    })) as Record<string, unknown>,
  );
}

/** Whether there is a hold to judge (PRC-547): the asset reads above none, or
 *  one is in force. */
function hasHoldToJudge(v: ConfidenceView): boolean {
  return v.readsAs !== 0 || v.holdInForce;
}

/** What one asset's hold was judged on. */
interface HoldJudgement {
  /** The tier record the hold was judged on. */
  view: ConfidenceView;
  routeTier: number | null;
  readings: Awaited<ReturnType<typeof readOutsideSources>>;
  holding: ReturnType<typeof holdingSources>;
}

/**
 * The aggregator-confirmed tier (0..3) for `asset` on `chain` — the
 * highest tier whose simulated-sell size clears `slippageBps`, best
 * route over the on-chain PAA list, minimum Tier 1 if the floor clears.
 * `0` if even the floor doesn't clear (or pricing is unavailable).
 * `null` if every aggregator quote failed (don't touch the counter).
 */
async function aggregatorConfirmedTier(
  env: Env,
  client: PublicClient,
  chain: ChainConfig,
  diamond: Address,
  /** The keeper EOA, when configured — 0x is asked only with an origin. */
  txOrigin: Address | undefined,
  asset: Address,
  slippageBps: bigint,
  sizesPad: readonly [bigint, bigint, bigint, bigint],
  cache: TickCache,
  /** The chain's adapter roster, read ONCE per tick by the caller (#2480
   *  r2). This pass only MEASURES a price and discards the calldata, so a
   *  roster from earlier in the tick is accurate enough, and re-reading it
   *  per (asset × token × size) probe would spend the Worker's subrequest
   *  budget on reads the measurement does not need. `null` means it could
   *  not be read: no aggregator evidence this tick, the counter untouched. */
  standing: RosterStanding | null,
): Promise<number | null> {
  if (standing === null) return null;
  // A fully read roster with no REAL venue enabled is not missing evidence:
  // no market a liquidation could sell into is listed, so the asset tiers at
  // 0 — the immediate-demotion direction — rather than keeping whatever tier
  // it had (#2480 r6, r8). "Real" is every enabled adapter except the
  // testnet mock (already filtered out of `slots` by the caller), counting
  // ones this keeper cannot name. A real venue that is listed but cannot be
  // asked from here (no key, say) is an unknown, not an absence, and stays
  // `null` with any other evidence that could not be gathered.
  if (!standing.read.incomplete && standing.slots.length === 0 && standing.read.unrecognized === 0) {
    return 0;
  }
  const assetPrice = await getAssetPadPrice(client, diamond, asset);
  if (!assetPrice) return 0; // not Liquid per the oracle ⇒ untierable

  // PAA quote tokens (resolved on-chain — falls back to [WETH]).
  let paa: readonly Address[];
  try {
    paa = (await client.readContract({
      address: diamond,
      abi: RELAY_ABI,
      functionName: 'getPaaAssets',
    })) as readonly Address[];
  } catch {
    return null;
  }
  const assetDec = await tokenDecimals(client, asset, cache);

  // best[i] = lowest slippage-bps seen at sizesPad[i] across PAA routes.
  const best: bigint[] = [-1n, -1n, -1n, -1n]; // -1 = no successful quote yet
  let anyQuoteSucceeded = false;

  for (const quote of paa) {
    if (quote.toLowerCase() === asset.toLowerCase()) continue;
    const qPrice = await getAssetPadPrice(client, diamond, quote);
    if (!qPrice) continue;
    const qDec = await tokenDecimals(client, quote, cache);

    for (let i = 0; i < 4; i++) {
      const sizePad = sizesPad[i];
      if (sizePad === 0n) continue;
      const sellAmount = baseUnitsForSizePad(
        sizePad,
        assetPrice.price,
        assetPrice.feedDec,
        assetDec,
      );
      if (sellAmount === 0n) continue;
      let res;
      try {
        res = await orchestrateServerQuotes(env, client, {
          chainId: chain.id,
          sellToken: asset,
          buyToken: quote,
          sellAmount,
          diamond,
          txOrigin,
          slippageBps: Number(slippageBps),
        }, standing);
      } catch {
        continue;
      }
      if (res.ranked.length === 0) continue;
      anyQuoteSucceeded = true;
      const buyAmount = res.ranked[0].expectedOutput;
      // realized vs oracle, in PAD terms — both legs share the same
      // PAD denomination so decimals cancel cleanly.
      const sellValuePad = padValueScaled(
        sellAmount,
        assetPrice.price,
        assetPrice.feedDec,
        assetDec,
      );
      const buyValuePad = padValueScaled(
        buyAmount,
        qPrice.price,
        qPrice.feedDec,
        qDec,
      );
      if (sellValuePad === 0n) continue;
      const slip =
        buyValuePad >= sellValuePad
          ? 0n
          : ((sellValuePad - buyValuePad) * BPS) / sellValuePad;
      if (best[i] === -1n || slip < best[i]) best[i] = slip;
    }
  }

  if (!anyQuoteSucceeded) return null;
  return measuredStep(best, slippageBps);
}

/** The time one asset's alert step may take: a change post and an
 *  out-of-step post, each bounded by the ops post timeout, plus its store
 *  reads and writes (#4075 r1). */
const ALERT_STEP_MS = 2 * OPS_POST_TIMEOUT_MS + 5_000;

/** The last moment an alert step may start: it then ends by the deadline
 *  plus half the run's margin, so the pass still starts its next run. Pure. */
export function alertStartCutoffMs(deadlineMs: number): number {
  return alertStopMs(deadlineMs) - ALERT_STEP_MS;
}

/** When every alert step's store call or post must have settled: one in
 *  flight then ends its step, whatever the store's own timeouts (#4075 r4).
 *  Pure. */
export function alertStopMs(deadlineMs: number): number {
  return deadlineMs + RUN_DEADLINE_MARGIN_MS / 2;
}

/** What a run shares across its chains: the outside sources' asks, for the
 *  silence record. */
interface RunShared {
  readonly tally: SourceTally;
}

/** Truthy flag value. */
function flagOn(v: string | undefined): boolean {
  return v === 'true' || v === '1';
}

/**
 * The minute of each hour at which each asset's reading is due, drawn at
 * random the first time the pass sees that (chain, asset, hour), so the time
 * cannot be foretold inside the hour (PRC-528). Kept in the process: a
 * restart draws again, which only makes the time less predictable.
 */
const drawnMinutes = new Map<string, number>();

/** The drawn minute for `key` in `hour`, drawing it on first sight; the
 *  previous hours' draws are dropped. */
export function drawnMinute(key: string, hour: number, random: () => number): number {
  const k = `${key}:${hour}`;
  let m = drawnMinutes.get(k);
  if (m === undefined) {
    for (const old of drawnMinutes.keys()) {
      if (Number(old.slice(old.lastIndexOf(':') + 1)) < hour) drawnMinutes.delete(old);
    }
    m = Math.floor(random() * 50);
    drawnMinutes.set(k, m);
  }
  return m;
}

/** The collateral assets of the chain's open ERC-20 offers (the indexer's
 *  record), and the assets named in `CONFIDENCE_EXTRA_ASSETS` (comma list):
 *  with the active loans' collateral, every asset the pass covers. */
async function offeredAndAskedAssets(env: Env, chainId: number): Promise<Address[]> {
  const out: string[] = [];
  try {
    const rows = await env.DB.prepare(
      `SELECT DISTINCT collateral_asset AS asset FROM offers
         WHERE chain_id = ?1 AND status = 'active' AND is_stub = 0 AND collateral_asset_type = 0`,
    )
      .bind(chainId)
      .all<{ asset: string }>();
    for (const r of rows.results ?? []) out.push(r.asset);
  } catch (err) {
    console.error(`[keeper] liq-confidence chain=${chainId} open offers unreadable: ${redactedError(err, { stack: false }).slice(0, 200)}`);
  }
  for (const a of (env.CONFIDENCE_EXTRA_ASSETS ?? '').split(',')) out.push(a.trim());
  return out.filter((a): a is Address => /^0x[0-9a-fA-F]{40}$/.test(a) && !/^0x0{40}$/.test(a));
}

async function runRelayForChain(
  env: Env,
  chain: ChainConfig,
  client: PublicClient,
  /** This run's deadline (#2572): nothing is signed after it. */
  deadlineMs: number,
  /** This run's index ({@link runIndex}), which picks the asset to start at. */
  run: number,
  shared: RunShared,
  random: () => number,
): Promise<void> {
  const diamond = chain.diamond as Address;
  const cfg = await loadConfig(client, diamond);
  if (!cfg) return; // facet not cut / RPC error / degenerate config

  // The keeper EOA: the quotes' transaction origin (read-only here) and the
  // signer of readings, steps and holds. Reads work without the key (0x is
  // then not asked); every send needs `isKeeperEnabled` and its own switch.
  const ctx = buildKeeperContext(env, chain, client, { notAfterMs: deadlineMs });
  // What an asset's hold is judged with. A keeper that cannot sign still judges
  // it, on one provider like any attempt, and `holdBlocker` stops the send.
  const unsigned = (on: PublicClient) => ({ client: on, wallet: undefined as never, notAfterMs: deadlineMs });
  const signer: SendContext = ctx ?? { ...unsigned(client), over: unsigned };
  const cannotSign = !isKeeperEnabled(env) || ctx === null ? 'the keeper cannot sign' : null;
  const readingBlocker =
    cannotSign ??
    (flagOn(env.CONFIDENCE_READING_ENABLED)
      ? null
      : `CONFIDENCE_READING_ENABLED ${describeFlagValue(env.CONFIDENCE_READING_ENABLED, false)}`);
  const holdBlocker =
    cannotSign ??
    (flagOn(env.LIQUIDITY_TIER_ENABLED)
      ? null
      : `LIQUIDITY_TIER_ENABLED ${describeFlagValue(env.LIQUIDITY_TIER_ENABLED, false)}`);
  const txOrigin = ctx?.wallet.account?.address as Address | undefined;
  // #4075: the ops alert for a confidence cap change, or a hold or release
  // that has not landed. Read-only, behind its own flag; never throws.
  const alertDeps = tierAlertArmed(env) ? d1TierAlertDeps(env) : null;
  const alertCtx = (asset: string, outsideHold: string | null): AlertContext => ({
    chainName: chain.name,
    chainId: chain.id,
    asset: asset.toLowerCase(),
    sendBlocker: holdBlocker,
    outsideHold,
    tieredTermsOn: cfg.tieredTermsOn,
  });
  // Alerts run beside the asset loop, one at a time in a queue of their own
  // (#4075 r1-r2): a slow ops chat never delays a send or the next asset, and
  // the alerts are not starved by a loop that uses the whole window. A step
  // starts only while it can finish inside half the run's margin past the
  // deadline. A step not started keeps its state and is assessed again next
  // run. A step never throws, so a loop that throws leaves no rejection.
  let alertQueue: Promise<void> = Promise.resolve();
  let alertsLeft = 0;
  const alert = (asset: string, o: TierObservation, outsideHold: string | null): void => {
    if (alertDeps === null) return;
    alertQueue = alertQueue.then(async () => {
      if (Date.now() > alertStartCutoffMs(deadlineMs)) {
        alertsLeft += 1;
        return;
      }
      const note = await runTierAlert(
        alertDeps,
        o,
        alertCtx(asset, outsideHold),
        Math.floor(Date.now() / 1000),
        alertStopMs(deadlineMs),
      );
      console.log(`[keeper] liq-confidence chain=${chain.name} asset=${asset.toLowerCase()} ${note}`);
    });
  };
  const seen0 = (v: ConfidenceView) => ({ cap: v.cap, readsAs: v.readsAs, holdInForce: v.holdInForce });
  // Lazily, once per chain tick — see `aggregatorConfirmedTier`. The
  // testnet mock adapter is left out of the MEASUREMENT: it pays a fixed,
  // prefunded amount, which is not market depth and must never decide a
  // hold (#2480 r7). It stays on the liquidation path, which reads its own
  // standing.
  let standing: Promise<RosterStanding | null> | undefined;
  const standingOnce = () =>
    (standing ??= readKeeperRouteStanding(env, client, chain.id, diamond, txOrigin).then(
      (st) => ({ ...st, slots: st.slots.filter((x) => x.kind !== 'testnetMock') }),
      () => null,
    ));

  // Discovery reads before anything is quoted or sent, so it stops at the
  // read cutoff (#2572 r8, rule 3) and the assets it found are still evaluated.
  const { assets: loanAssets, cutShort } = await activeCollateralAssets(client, diamond, run, readCutoffMs(deadlineMs));
  if (cutShort) {
    console.log(
      `[keeper] liq-confidence chain=${chain.name} read cutoff reached during asset discovery; evaluating ${loanAssets.length} asset(s) found, the rest of the book next run`,
    );
  }
  const seen = new Set<string>();
  const assets: Address[] = [];
  for (const a of [...loanAssets, ...(await offeredAndAskedAssets(env, chain.id))]) {
    const k = a.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    assets.push(a);
  }
  if (assets.length === 0) return;

  // One cache for this chain's whole tick — see the TickCache note. It dies
  // with this function, so nothing carries between chains or between ticks.
  const cache = newTickCache();
  let submits = 0;

  const send = async (fn: 'recordReading' | 'callStep' | 'holdTier', args: readonly unknown[], said: string, on: SendContext = ctx!) => {
    if (submits >= MAX_SUBMITS_PER_TICK) {
      console.log(`${said}; not sent: submit cap reached`);
      return;
    }
    try {
      const hash = await sendChecked(on, { address: diamond, abi: RELAY_ABI, functionName: fn, args });
      submits += 1;
      console.log(`${said}; ${fn} tx=${hash}`);
    } catch (err) {
      // Not sent, or not known to be: the next run reads the chain again.
      reportSendError(`${said}; ${fn}`, err, `failed: ${redactedError(err, { stack: false }).slice(0, 250)}`);
    }
  };

  // From a start that moves each run (#2572 r5, rule 2): the deadline below
  // would otherwise cut the same assets off every run.
  for (const asset of rotate(assets, run)) {
    if (Date.now() >= deadlineMs) {
      console.log(`[keeper] liq-confidence chain=${chain.name} run deadline reached; remaining assets left for the next run`);
      break;
    }
    const key = asset.toLowerCase();
    let view: ConfidenceView;
    try {
      view = await readConfidenceView(client, diamond, asset);
    } catch {
      continue;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const head =
      `[keeper] liq-confidence chain=${chain.name} asset=${key} held=${view.held} reads=${view.readsAs} ` +
      `proven=${view.proven} counted=${view.counted}/${view.needed}`;

    // 1. The hour's reading (PRC-528), at the drawn minute.
    const minute = drawnMinute(`${chain.id}:${key}`, Math.floor(nowSec / 3600), random);
    if (readingDue(view, nowSec, minute)) {
      if (readingBlocker !== null) console.log(`${head}: reading due (not sent: ${readingBlocker})`);
      else await send('recordReading', [asset], `${head}: reading`);
    }
    // 2. A step the chain says is due (PRC-521, PRC-542).
    if (stepDue(view)) {
      if (readingBlocker !== null) console.log(`${head}: step due (not sent: ${readingBlocker})`);
      else await send('callStep', [asset], `${head}: step`);
    }
    // 3. The hold (PRC-547): only where the asset reads above none.
    if (!hasHoldToJudge(view)) {
      // No hold to judge; the alert still reports a cap change the chain shows.
      alert(asset, { ...seen0(view), measured: null, routeTier: null, chainTier: null }, null);
      continue;
    }
    // One provider for the measurement, the gate and the send (#4921). The
    // chain cannot check what the hold rests on, so it is judged on the tier
    // record read again at one block after the last quote. The route prices
    // are not read again: they size the quotes, and a hold can only lower the
    // tier the asset reads.
    let judged: HoldJudgement;
    try {
      const quotable = await standingOnce();
      const cutoffMs = readCutoffMs(deadlineMs);
      judged = await withAttempt(signer, { cutoffMs }, async (on): Promise<HoldJudgement> => {
        await boundedCall(cutoffMs, 'the opening head', () => openingHead(on.client));
        const routeTier = await aggregatorConfirmedTier(
          env,
          on.client,
          chain,
          diamond,
          txOrigin,
          asset,
          cfg.slippageBps,
          cfg.sizesPad,
          cache,
          quotable,
        );
        // Outside sources are read only when the routes reach the top tier, the
        // one step they can hold back.
        const readings = routeTier === MAX_TIER ? await readOutsideSources(env, chain.id, asset) : [];
        const holding = holdingSources(readings);
        const now = await readConfidenceView(gateOf(on.client), diamond, asset);
        const target = hasHoldToJudge(now) ? holdDecision(now, routeTier, holding.length > 0, Math.floor(Date.now() / 1000)) : null;
        const outside = readings.length
          ? ' outside=' + readings.map((r) => `${MARKET_DATA_SETTINGS[r.source].name}:${r.asked ? r.answer : 'not asked'}`).join(',')
          : '';
        const said = `${head} routes=${routeTier ?? 'unanswered'}${outside}`;
        if (target === null) console.log(`${said} (hold unchanged)`);
        else if (holdBlocker !== null) console.log(`${said}; would hold at ${target.tier} (${target.why}; not sent: ${holdBlocker})`);
        else await send('holdTier', [asset, target.tier, target.reason], `${said}; hold at ${target.tier} (${target.why})`, on);
        return { view: now, routeTier, readings, holding };
      });
    } catch (err) {
      console.log(`${head} hold not judged, left as it is: ${redactedError(err, { stack: false }).slice(0, 250)}`);
      judged = { view, routeTier: null, readings: [], holding: [] };
    }
    view = judged.view;
    const { routeTier } = judged;
    if (judged.readings.length) tallyReadings(shared.tally, judged.readings);
    const outsideHolds = judged.holding.length > 0;
    const outsideHold = outsideHolds
      ? `held by outside market data: ${judged.holding.map((src) => MARKET_DATA_SETTINGS[src].name).join(', ')}`
      : null;
    if (alertDeps !== null) {
      // The chain's own depth measurement, for the alert's evidence line only.
      let chainTier: number | null = null;
      if (routeTier !== null) {
        try {
          chainTier = Number(
            (await client.readContract({
              address: diamond,
              abi: RELAY_ABI,
              functionName: 'getLiquidityTier',
              args: [asset],
            })) as number | bigint,
          );
        } catch {
          chainTier = null;
        }
      }
      const measured = routeTier === null ? null : outsideHolds && view.readsAs >= MAX_TIER ? MAX_TIER - 1 : routeTier;
      alert(asset, { ...seen0(view), measured, routeTier, chainTier }, outsideHold);
    }
  }
  // The alerts already queued finish here, each bounded (see `alert`).
  await alertQueue;
  if (alertsLeft > 0) {
    console.log(`[keeper] liq-confidence chain=${chain.name} alert: ${alertsLeft} asset(s) left for the next run (deadline)`);
  }
}

/**
 * The pass's rule and the outside sources' postures, stated once per run,
 * naming no key. Returns the line.
 */
export function stateTierRule(env: Env): string {
  const line =
    `[keeper] liq-confidence rule: the confidence tier is earned on the chain (ConfidenceTierFacet); ` +
    `this pass records one reading an hour per covered asset at a minute drawn at random, calls steps ` +
    `the chain says are due, and holds an asset below its tier where the sale routes clear less (or ` +
    `an outside source answers clearly against it at the top), renewing the hold while that stands; ` +
    `runs start at a random point in the first ${jitterSec(env)}s of each minute: ` +
    describePostures(sourcePostures(env, OUTSIDE_TIER_SOURCES));
  console.log(line);
  return line;
}

/** How the pass waits and draws its random start. Tests pass their own. */
export interface RunDeps {
  readonly sleep: (ms: number) => Promise<void>;
  readonly random: () => number;
}

const REAL_DEPS: RunDeps = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: Math.random,
};

export async function runLiquidityConfidence(env: Env, tick: PassTick, deps: RunDeps = REAL_DEPS): Promise<void> {
  stateTierRule(env);
  // Rule 2: start at a point that cannot be predicted inside the cadence,
  // taking at most a third of the read window so the demotions still run.
  const room = Math.max(0, (readCutoffMs(tick.deadlineMs) - Date.now()) / 3);
  const delayMs = Math.floor(deps.random() * Math.min(jitterSec(env) * 1000, room));
  if (delayMs > 0) await deps.sleep(delayMs);

  const shared: RunShared = { tally: newSourceTally() };
  // Chains side by side, assets from a rotating start (#2572 r5, `runWindow.ts`).
  const run = runIndex(tick, 60_000);
  await Promise.all(
    getChainConfigs(env).map(async (chain) => {
      if (Date.now() >= tick.deadlineMs) {
        console.log(`[keeper] liq-confidence run deadline reached before chain=${chain.name}; resumes next run`);
        return;
      }
      try {
        const client = readClient(chain.providers);
        await runRelayForChain(env, chain, client, tick.deadlineMs, run, shared, deps.random);
      } catch (err) {
        console.error(
          `[keeper] runLiquidityConfidence chain=${chain.name} failed: ${redactedError(err, { stack: false }).slice(0, 250)}`,
        );
      }
    }),
  );
  await recordSourceAnswers(env, shared.tally, Math.floor(Date.now() / 1000));
}
