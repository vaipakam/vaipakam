/**
 * apps/keeper — the confidence-tier pass (`keeperTier`, §4.4 step 5 of
 * docs/DesignsAndPlans/MarketRateWidgetAndDepthTieredLTV.md), under the rule
 * the owner approved on 2026-11-29 (draft 2, with security's additions).
 *
 * The on-chain `getLiquidityTier` view is a deliberately conservative
 * pre-screen (Uni-V3-clone family only, single-hop, in-tick approximation).
 * Each run this pass asks the platform's own sale routes (0x / 1inch, through
 * the same machinery the liquidator uses) what a sale of each tier's test
 * size would net, and moves `keeperTier(asset)` by the rule in
 * `tierEvidence.ts`:
 *   - a step up one at a time, after the routes AND the chain's own
 *     measurement have confirmed that step's depth for the whole time at
 *     depth (`LIQ_CONFIDENCE_STEP_HOURS`, 24 by default, for a step below the
 *     top; `LIQ_CONFIDENCE_TOP_STEP_DAYS`, 7 by default, for the top), with
 *     no time counted across a gap over `LIQ_CONFIDENCE_INTERVAL_MINUTES`
 *     (15 by default) between runs with evidence;
 *   - a step down at once, by any number of steps;
 *   - a run in which no route answers changes nothing;
 *   - each run starts at a random point in the first
 *     `LIQ_CONFIDENCE_JITTER_SECONDS` (20 by default) of its minute, so run
 *     times cannot be predicted inside the cadence;
 *   - outside market data (DeFiLlama, CoinGecko, each behind its own switch
 *     and key, #4077) only holds an asset at the top step one below it, on a
 *     clear answer against it (`outsideTierSources.ts`).
 * The chain enforces the ceiling: `effectiveTier = min(getLiquidityTier,
 * keeperTier)`, so a compromised KEEPER_ROLE key can only lower a tier.
 *
 * Gating: the pass always measures and keeps its evidence (keeper-private,
 * `keeper_tier_evidence`), so when sends are armed the tiers catch up on
 * evidence already gathered. It sends `setKeeperTier` only when
 * `LIQUIDITY_TIER_ENABLED` is on (shipped off), the keeper can sign
 * (`KEEPER_ENABLED` and `KEEPER_PRIVATE_KEY`), and `depthTieredLtvEnabled` is
 * on for the chain. Each change it would make is stated with its evidence
 * either way.
 *
 * Alert (#4075, `tierAlert.ts`): behind its own `LIQUIDITY_TIER_ALERT_ENABLED`
 * (shipped off), the pass tells the ops chat when an asset's keeperTier on
 * chain changes, and when the tier stays out of step with its evidence for
 * longer than the rule needs to close the gap. Read-only.
 */

import {
  createPublicClient,
  http,
  erc20Abi,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import {
  ConfigFacetABI,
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
import { buildKeeperContext, describeFlagValue, isKeeperEnabled } from './keeper';
import {
  orchestrateServerQuotes,
  readKeeperRouteStanding,
  type RosterStanding,
} from './serverQuotes';
import { batchedRead } from './batchRead';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { describePostures, MARKET_DATA_SETTINGS, sourcePostures } from './marketDataSources';
import {
  getTierEvidence,
  MAX_TIER,
  measuredStep,
  nextKeeperTier,
  putTierEvidence,
  type TierEvidenceRow,
  type TierRules,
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

/** ConfigFacet hosts `getDepthTierConfigBundle` / `getPaaAssets` /
 *  `getKeeperTier` / `setKeeperTier`; OracleFacet `getAssetPrice`;
 *  MetricsFacet `getActiveLoansCount` / `getActiveLoansPaginated`;
 *  LoanFacet `getLoanDetails`. Merge so viem resolves every selector. */
const RELAY_ABI: Abi = [
  ...(ConfigFacetABI as Abi),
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
/** Hard cap on `setKeeperTier` submissions per tick. */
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

/** The rule's times from the settings (rule 3 and the gap rule). */
export function tierRules(env: Env): TierRules {
  return {
    stepSec: boundedSetting(env.LIQ_CONFIDENCE_STEP_HOURS, 24, 24, 720) * 3_600,
    topStepSec: boundedSetting(env.LIQ_CONFIDENCE_TOP_STEP_DAYS, 7, 7, 90) * 86_400,
    intervalSec: boundedSetting(env.LIQ_CONFIDENCE_INTERVAL_MINUTES, 15, 1, 60) * 60,
  };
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
  env: Env,
): Promise<
  | {
      slippageBps: bigint;
      sizesPad: readonly [bigint, bigint, bigint, bigint]; // floor, t1, t2, t3
      rules: TierRules;
      /** `depthTieredLtvEnabled`: when off, evidence is still kept but no
       *  `setKeeperTier` is sent. */
      submitGloballyEnabled: boolean;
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
  const depthTieredLtvEnabled = Boolean(bundle[0]);
  const slippageBps = BigInt(bundle[1] as bigint);
  const floorSizePad = BigInt(bundle[4] as bigint);
  const tier1SizePad = BigInt(bundle[5] as bigint);
  const tier2SizePad = BigInt(bundle[6] as bigint);
  const tier3SizePad = BigInt(bundle[7] as bigint);
  if (slippageBps === 0n || floorSizePad === 0n) return null; // sanity
  return {
    slippageBps,
    sizesPad: [floorSizePad, tier1SizePad, tier2SizePad, tier3SizePad],
    rules: tierRules(env),
    submitGloballyEnabled: depthTieredLtvEnabled,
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
 * market instants. That matters asymmetrically here: a tier PROMOTION needs
 * `minChecks` consecutive ticks and would absorb a blip, but a DEMOTION is
 * immediate by design, so one stale price can drop an asset's keeperTier — and
 * keeperTier governs LTV. The pre-existing code already carries a smaller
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

async function runRelayForChain(
  env: Env,
  chain: ChainConfig,
  client: PublicClient,
  /** This run's deadline (#2572): no tier change is signed after it. */
  deadlineMs: number,
  /** This run's index ({@link runIndex}), which picks the asset to start at. */
  run: number,
  shared: RunShared,
): Promise<void> {
  const diamond = chain.diamond as Address;
  const cfg = await loadConfig(client, diamond, env);
  if (!cfg) return; // facet not cut / RPC error / degenerate config

  // The keeper EOA: the quotes' transaction origin (read-only here) and
  // the `setKeeperTier` signer. Reads work without the key (0x is then
  // not asked; each aggregator's taker is its adapter either way); writes
  // need `isKeeperEnabled` and this pass's own switch.
  const ctx = buildKeeperContext(env, chain, client, { notAfterMs: deadlineMs });
  const armed = env.LIQUIDITY_TIER_ENABLED === 'true' || env.LIQUIDITY_TIER_ENABLED === '1';
  const sendBlocker = !cfg.submitGloballyEnabled
    ? 'depthTieredLtvEnabled is off on this chain'
    : !armed
      ? `LIQUIDITY_TIER_ENABLED ${describeFlagValue(env.LIQUIDITY_TIER_ENABLED, false)}`
      : !isKeeperEnabled(env) || ctx === null
        ? 'the keeper cannot sign'
        : null;
  const txOrigin = ctx?.wallet.account?.address as Address | undefined;
  // #4075: the ops alert for a tier change, or a tier out of step with its
  // evidence. Read-only, behind its own flag; the step never throws.
  const alertDeps = tierAlertArmed(env) ? d1TierAlertDeps(env) : null;
  const alertCtx = (asset: string, outsideHold: string | null): AlertContext => ({
    chainName: chain.name,
    chainId: chain.id,
    asset: asset.toLowerCase(),
    sendBlocker,
    outsideHold,
    tieredTermsOn: cfg.submitGloballyEnabled,
  });
  // Alerts run beside the asset loop, one at a time in a queue of their own
  // (#4075 r1-r2): a slow ops chat never delays a tier send or the next
  // asset, and the alerts are not starved by a loop that uses the whole
  // window. A step starts only while it can finish (two bounded posts plus
  // its store calls) inside half the run's margin past the deadline, so a
  // slow chat cannot cost the pass its next run. A step not started keeps its
  // state and is assessed again next run. A step never throws, so a loop that
  // throws leaves no rejection behind.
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
        cfg.rules,
        alertStopMs(deadlineMs),
      );
      console.log(`[keeper] liq-confidence chain=${chain.name} asset=${asset.toLowerCase()} ${note}`);
    });
  };
  // Lazily, once per chain tick — see `aggregatorConfirmedTier`. The
  // testnet mock adapter is left out of the MEASUREMENT: it pays a fixed,
  // prefunded amount, which is not market depth and must never earn a tier
  // (#2480 r7). It stays on the liquidation path, which reads its own
  // standing.
  let standing: Promise<RosterStanding | null> | undefined;
  const standingOnce = () =>
    (standing ??= readKeeperRouteStanding(env, client, chain.id, diamond, txOrigin).then(
      (st) => ({ ...st, slots: st.slots.filter((x) => x.kind !== 'testnetMock') }),
      () => null,
    ));

  // Discovery reads before anything is quoted or sent, so it stops at the
  // read cutoff (#2572 r8, rule 3) and the assets it found are still evaluated.
  const { assets, cutShort } = await activeCollateralAssets(client, diamond, run, readCutoffMs(deadlineMs));
  if (cutShort) {
    console.log(
      `[keeper] liq-confidence chain=${chain.name} read cutoff reached during asset discovery; evaluating ${assets.length} asset(s) found, the rest of the book next run`,
    );
  }
  if (assets.length === 0) return;

  // One cache for this chain's whole tick — see the TickCache note. It dies
  // with this function, so nothing carries between chains or between ticks.
  const cache = newTickCache();
  let submits = 0;

  // From a start that moves each run (#2572 r5, rule 2): the deadline below
  // would otherwise cut the same assets off every run, and their demotions are
  // the fail-safe.
  for (const asset of rotate(assets, run)) {
    // #2572 r4 — past the deadline nothing more is signed, and a run still in
    // flight holds back the next one, whose demotions are the fail-safe.
    if (Date.now() >= deadlineMs) {
      console.log(`[keeper] liq-confidence chain=${chain.name} run deadline reached; remaining assets left for the next run`);
      break;
    }
    const key = asset.toLowerCase();
    let keeperTier: number;
    try {
      keeperTier = Number(
        (await client.readContract({
          address: diamond,
          abi: RELAY_ABI,
          functionName: 'getKeeperTier',
          args: [asset],
        })) as number | bigint,
      );
    } catch {
      continue;
    }
    if (keeperTier < 1 || keeperTier > MAX_TIER) keeperTier = 1;

    const routeTier = await aggregatorConfirmedTier(
      env,
      client,
      chain,
      diamond,
      txOrigin,
      asset,
      cfg.slippageBps,
      cfg.sizesPad,
      cache,
      await standingOnce(),
    );
    // Rule 1: no route answered — no evidence, nothing moves, nothing written.
    // The alert still reports a tier change the chain shows.
    if (routeTier === null) {
      alert(asset, { keeperTier, measured: null, routeTier: null, chainTier: null, upDepthSec: null }, null);
      continue;
    }

    // Rule 6: outside sources are read only when the routes reach the top
    // tier, the one step they can hold back.
    let measured = routeTier;
    let outside = '';
    let outsideHold: string | null = null;
    if (routeTier === MAX_TIER) {
      const readings = await readOutsideSources(env, chain.id, asset);
      tallyReadings(shared.tally, readings);
      const holding = holdingSources(readings);
      if (holding.length > 0) {
        measured = MAX_TIER - 1;
        outsideHold = `held by outside market data: ${holding.map((src) => MARKET_DATA_SETTINGS[src].name).join(', ')}`;
      }
      outside =
        ' outside=' +
        readings
          .map((r) => `${MARKET_DATA_SETTINGS[r.source].name}:${r.asked ? r.answer : 'not asked'}`)
          .join(',') +
        (holding.length > 0 ? ` (held one step below the top)` : '');
    }

    // Rule 3 and 5: the chain's own measurement of the same sizes.
    let chainTier: number | null;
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

    let recorded: TierEvidenceRow | null;
    try {
      recorded = await getTierEvidence(env.KEEPER_DB, chain.id, key);
    } catch (err) {
      console.error(
        `[keeper] liq-confidence chain=${chain.name} asset=${key} evidence unreadable, skipped: ${redactedError(err, { stack: false }).slice(0, 200)}`,
      );
      continue;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const { target, row, held, note } = nextKeeperTier(
      recorded,
      { measured, chainTier },
      keeperTier,
      chain.id,
      key,
      nowSec,
      cfg.rules,
    );
    // Rule 8: each step and its evidence is stated.
    // The upward gap is timed by the rule's own count (`held` is the
    // evidence the store keeps until a send lands), never a second count.
    const upDepthSec = held.toward_tier === keeperTier + 1 ? held.depth_seconds : null;
    alert(asset, { keeperTier, measured, routeTier, chainTier, upDepthSec }, outsideHold);
    const said =
      `[keeper] liq-confidence chain=${chain.name} asset=${key} agg=${routeTier} measured=${measured} ` +
      `chain=${chainTier ?? 'unread'} keeperTier=${keeperTier}${outside}: ${note}`;

    if (target === null) {
      await putTierEvidence(env.KEEPER_DB, row);
      console.log(`${said} (no change)`);
      continue;
    }
    // From here a target exists. Until a send for it is accepted the store
    // keeps `held` — the evidence, with the chain's current tier (#2572 r4).
    if (sendBlocker !== null) {
      await putTierEvidence(env.KEEPER_DB, held);
      console.log(`${said}; would set keeperTier ${keeperTier}→${target} (not sent: ${sendBlocker})`);
      continue;
    }
    if (submits >= MAX_SUBMITS_PER_TICK) {
      await putTierEvidence(env.KEEPER_DB, held);
      console.log(`[keeper] liq-confidence chain=${chain.name} submit cap reached`);
      break;
    }
    let hash: Hex;
    try {
      const account = ctx!.wallet.account!;
      hash = await ctx!.wallet.writeContract({
        address: diamond,
        abi: RELAY_ABI,
        functionName: 'setKeeperTier',
        args: [asset, target],
        account,
        chain: ctx!.wallet.chain,
      });
    } catch (err) {
      // Not sent, or not known to be: the store keeps the evidence, and the
      // next run re-reads the chain's tier and re-derives the target from
      // fresh quotes. A deadline refusal reads as a deferral (#2572).
      reportSendError(
        `[keeper] liq-confidence chain=${chain.name} asset=${key} setKeeperTier ${keeperTier}→${target}`,
        err,
        `failed: ${redactedError(err, { stack: false }).slice(0, 250)}`,
      );
      await putTierEvidence(env.KEEPER_DB, held);
      continue;
    }
    // Sent: the hash is logged before any bookkeeping (#2572 r5), and a
    // bookkeeping failure is reported on its own without stopping the other
    // assets. A row left unwritten still names the old tier, so once the
    // change lands the next run starts a new count (see `nextKeeperTier`).
    submits += 1;
    console.log(`${said}; setKeeperTier ${keeperTier}→${target} tx=${hash}`);
    try {
      await putTierEvidence(env.KEEPER_DB, row);
    } catch (err) {
      console.error(
        `[keeper] liq-confidence chain=${chain.name} asset=${key} tx=${hash} sent but its evidence was not recorded: ${redactedError(err, { stack: false }).slice(0, 200)}`,
      );
    }
  }
  // The alerts already queued finish here, each bounded (see `alert`).
  await alertQueue;
  if (alertsLeft > 0) {
    console.log(`[keeper] liq-confidence chain=${chain.name} alert: ${alertsLeft} asset(s) left for the next run (deadline)`);
  }
}

/**
 * Rule 8 — the rule's settings and the outside sources' postures, stated
 * once per run, naming no key. Returns the line.
 */
export function stateTierRule(env: Env): string {
  const r = tierRules(env);
  const line =
    `[keeper] liq-confidence rule: a step up needs its depth confirmed by the sale routes and the ` +
    `chain's own measurement for ${r.stepSec}s (${r.topStepSec}s to the top tier), counting no gap ` +
    `over ${r.intervalSec}s between runs; a step down is at once; runs start at a random point in ` +
    `the first ${jitterSec(env)}s of each minute; no on-chain governance lowering exists yet; ` +
    `outside sources only hold the top tier back (a clear answer against holds it one step below; ` +
    `a failed request holds nothing): ` +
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
        const client = createPublicClient({ transport: http(chain.rpc) });
        await runRelayForChain(env, chain, client, tick.deadlineMs, run, shared);
      } catch (err) {
        console.error(
          `[keeper] runLiquidityConfidence chain=${chain.name} failed: ${redactedError(err, { stack: false }).slice(0, 250)}`,
        );
      }
    }),
  );
  await recordSourceAnswers(env, shared.tally, Math.floor(Date.now() / 1000));
}
