/**
 * apps/keeper — the confidence-tier pass (#4083,
 * docs/DesignsAndPlans/OnChainConfidenceTierDesign.md).
 *
 * An asset's confidence tier is earned on the chain (`ConfidenceTierFacet`):
 * readings that anyone may record, hourly verdicts, steps that anyone may
 * call. This pass, every minute, for each asset it covers, in this order: the
 * assets named in `CONFIDENCE_EXTRA_ASSETS`, those an active loan lends or
 * holds as collateral, then those only an open offer or a funded Auto-lend
 * slot names (at most MAX_BOOK_ASSETS at once, by turns long enough to earn a
 * step). For each it does what `tierEvidence.ts` sets out:
 *   - records two readings an hour, at minutes drawn at random for that
 *     hour, the second at least the confirmation gap after the first landed
 *     (PRC-528, PRM-116), and calls any step the chain says is due
 *     (`CONFIDENCE_READING_ENABLED`, shipped off). On a network whose pending
 *     transactions are public a reading goes only by the chain's private
 *     route, with no public fallback; with none, the reading is skipped, the
 *     skip is stated and the ops chat is told (PLT-123);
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
 * the pass needs to close the gap. Read-only. Behind
 * `CONFIDENCE_NO_VERDICT_ALERT_ENABLED` (shipped off, #4450,
 * `confidenceNoVerdict.ts`), it tells the ops chat when the keeper's readings
 * gave no verdict on an asset's held step for as many hours in a row as a
 * loss needs (PRC-554).
 */

import {
  erc20Abi,
  zeroAddress,
  type Abi,
  type Address,
  type PublicClient,
} from 'viem';
import {
  ConfigFacetABI,
  ConfidenceTierFacetABI,
  OracleFacetABI,
} from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import type { PassTick } from './passSchedule';
import { reportSendError } from './submissionQueue';
import { readCutoffMs, runIndex, RUN_DEADLINE_MARGIN_MS } from './runWindow';
import { pickBatch, rotate } from './rotate';
import { loanAssetsNow } from './loanAssetList';
import { getChainConfigs } from './env';
import { gateOf, openingHead, sendChecked, withAttempt, type Attemptable } from './attempt';
import { buildKeeperContext, describeFlagValue, isKeeperEnabled, type KeeperContext } from './keeper';
import {
  orchestrateServerQuotes,
  readKeeperRouteStanding,
  type RosterStanding,
} from './serverQuotes';
import { batchedRead, settleBy, type BatchResult } from './batchRead';
import { betterOf, NO_QUOTE, quotePools, settleStep, type DepthRoutes, type SizeAnswer } from './routeDepth';
import { boundedCall } from './passReader';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { describePostures, MARKET_DATA_SETTINGS, sourcePostures } from './marketDataSources';
import {
  drawReadingMinutes,
  holdDecision,
  MAX_TIER,
  NO_READING_SENDS,
  READING_GAP_SEC,
  readingStep,
  stepDue,
  toConfidenceView,
  type ConfidenceView,
  type ReadingDraw,
  type ReadingSends,
} from './tierEvidence';
import { mustSendUnseen, unseenSendRoute, withPrivateOnly } from './submissionRoute';
import { resolveOpsAlert, resolveOpsAlertConfirmed, sendOpsAlert } from './opsAlert';
import { getOpsAlert } from './db';
import { runNoVerdictAlert, toConfidenceHour, type NoVerdictDeps } from './confidenceNoVerdict';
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
import { revertName } from './callErrors';

/** ConfigFacet hosts `getDepthTierConfigBundle` / `getPaaAssets`;
 *  ConfidenceTierFacet the tier's reads and steps; OracleFacet
 *  `getAssetPrice`. Merge so viem resolves every selector. */
const RELAY_ABI: Abi = [
  ...(ConfigFacetABI as Abi),
  ...(ConfidenceTierFacetABI as Abi),
  ...(OracleFacetABI as Abi),
];

/** Hard cap on distinct loan assets re-evaluated per tick — a
 *  busy book shouldn't burn the whole aggregator-quote budget. */
const MAX_ASSETS_PER_TICK = 24;
/** Hard cap on submissions (readings, steps, holds) per chain per tick. */
const MAX_SUBMITS_PER_TICK = 8;

/** The most assets at once, per chain, that are covered only because an open
 *  offer or a funded Auto-lend slot names them. Anyone can put an asset there
 *  at little cost, so their number bounds what the pass spends on them, and
 *  they come after the named assets and the loans' (see {@link bookTurn}). */
export const MAX_BOOK_ASSETS = 12;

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
      /** The quote tokens (falls back on chain to [WETH]); null when unread. */
      paa: readonly Address[] | null;
    }
  | null
> {
  const [config, quoteTokens] = await batchedRead(
    client,
    ['getDepthTierConfigBundle', 'getPaaAssets'].map((functionName) => ({ address: diamond, abi: RELAY_ABI, functionName })),
    'liq-confidence config',
  );
  if (config?.status !== 'success') return null;
  const bundle = config.result as readonly unknown[];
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
    paa: quoteTokens?.status === 'success' ? (quoteTokens.result as readonly Address[]) : null,
  };
}

/**
 * What this pass remembers of tokens: `decimals()` for DECIMALS_KEPT_MS. A
 * token's decimals do not change, and every asset under evaluation asks for its
 * own and every quote token's.
 *
 * PRICES ARE NOT KEPT (Codex #1993 r1). `getAssetPrice` reads a live feed and
 * a run is not atomic: it asks one asset's routes after another, during which a
 * feed round can advance, and a hold rests on the comparison. One request at
 * the start of the run prices every token, which SIZES the sales; what a sale
 * brings is JUDGED on prices read again in the same request as its quotes, at
 * the same block ({@link routeTierOf}).
 *
 * SCOPED PER CHAIN: the same address is a different token on another chain.
 *
 * ONLY SUCCESSES ARE KEPT. An unread `decimals()` counts as 18 for that asset,
 * and a remembered 18 for a 6-decimal token would skew every slippage figure
 * computed from it. A failed read is asked again at the next look.
 */
interface TickCache {
  decimals: Map<string, number>;
}

/** How long a token's decimals are taken as read: one hour, since they come
 *  from one provider's answer and a wrong one would skew every figure until
 *  it is asked again. */
export const DECIMALS_KEPT_MS = 3_600_000;
const keptDecimals = new Map<number, { since: number; decimals: Map<string, number> }>();

function newTickCache(chainId: number): TickCache {
  let kept = keptDecimals.get(chainId);
  if (!kept || Date.now() - kept.since >= DECIMALS_KEPT_MS) {
    kept = { since: Date.now(), decimals: new Map() };
    keptDecimals.set(chainId, kept);
  }
  return { decimals: kept.decimals };
}

/** Forget every token's decimals (tests). */
export function resetKeptDecimals(): void {
  keptDecimals.clear();
}

/** What sizing and judging a sale needs to know of a token. */
interface TokenFacts {
  /** The Diamond's price for it; null when stale, missing or zero. */
  price: { price: bigint; feedDec: number } | null;
  /** Its decimals; 18 when they could not be read. */
  decimals: number;
}

/** `getAssetPrice`'s answer; null when it did not answer, or answered zero. */
function priceOf(r: BatchResult | undefined): TokenFacts['price'] {
  const p = r?.status === 'success' ? (r.result as readonly [bigint, number]) : null;
  return p === null || p[0] === 0n ? null : { price: BigInt(p[0]), feedDec: Number(p[1]) };
}

const priceRead = (diamond: Address, token: Address) => ({
  address: diamond,
  abi: RELAY_ABI,
  functionName: 'getAssetPrice',
  args: [token],
});

/**
 * The facts of `tokens`, in one request, so they are priced at the same
 * moment. Never kept between runs (see {@link TickCache}); only decimals that
 * answered in range are.
 */
async function readTokenFacts(client: PublicClient, diamond: Address, tokens: readonly Address[], cache: TickCache): Promise<TokenFacts[]> {
  const unknown = tokens.filter((t) => !cache.decimals.has(t.toLowerCase()));
  const res = await batchedRead(
    client as never,
    [
      ...tokens.map((t) => priceRead(diamond, t)),
      ...unknown.map((t) => ({ address: t, abi: erc20Abi, functionName: 'decimals' })),
    ],
    'liq-confidence prices',
  );
  unknown.forEach((t, i) => {
    const r = res[tokens.length + i];
    const d = r?.status === 'success' ? Number(r.result) : NaN;
    // An answer out of range is not trusted, so it is not kept either.
    if (Number.isFinite(d) && d >= 0 && d <= 36) cache.decimals.set(t.toLowerCase(), d);
  });
  return tokens.map((t, i) => ({
    price: priceOf(res[i]),
    decimals: cache.decimals.get(t.toLowerCase()) ?? 18,
  }));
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

const confidenceRead = (diamond: Address, asset: Address) => ({
  address: diamond,
  abi: RELAY_ABI,
  functionName: 'getConfidenceTier',
  args: [asset],
});

/** One asset's tier record. */
async function readConfidenceView(client: PublicClient, diamond: Address, asset: Address): Promise<ConfidenceView> {
  return toConfidenceView((await client.readContract(confidenceRead(diamond, asset))) as Record<string, unknown>);
}

/** Every asset's tier record, in one request; an asset whose record did not
 *  answer has none. */
async function readConfidenceViews(client: PublicClient, diamond: Address, assets: readonly Address[]): Promise<Map<Address, ConfidenceView>> {
  const res = await batchedRead(client, assets.map((a) => confidenceRead(diamond, a)), 'liq-confidence getConfidenceTier');
  const out = new Map<Address, ConfidenceView>();
  assets.forEach((a, i) => {
    if (res[i]?.status === 'success') out.set(a, toConfidenceView(res[i].result as Record<string, unknown>));
  });
  return out;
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

/** How long the measurement takes the Diamond's list of sale contracts as read.
 *  It only prices with them; what is sent on is measured with the list read
 *  again (and a close-out always reads its own, `serverQuotes.ts`). */
export const ROSTER_KEPT_MS = 15 * 60_000;
const keptStandings = new Map<string, { at: number; standing: RosterStanding }>();

/** Forget every remembered list of sale contracts (tests). */
export function resetKeptStandings(): void {
  keptStandings.clear();
}

/**
 * The sale contracts the measurement asks, null when the list could not be
 * read. The testnet mock adapter is left out: it pays a fixed, prefunded
 * amount, which is not market depth and must never decide a hold (#2480 r7).
 * It stays on the liquidation path, which reads its own standing. Only a list
 * read whole is remembered.
 */
async function measuredStanding(
  env: Env,
  client: PublicClient,
  chainId: number,
  diamond: Address,
  txOrigin: Address | undefined,
  /** `'remembered'` accepts a list up to ROSTER_KEPT_MS old. */
  how: 'remembered' | 'fresh',
): Promise<RosterStanding | null> {
  const key = `${chainId}:${diamond.toLowerCase()}`;
  const kept = keptStandings.get(key);
  if (how === 'remembered' && kept !== undefined && Date.now() - kept.at < ROSTER_KEPT_MS) return kept.standing;
  const at = Date.now();
  let read: RosterStanding;
  try {
    read = await readKeeperRouteStanding(env, client, chainId, diamond, txOrigin);
  } catch {
    return null;
  }
  const standing = { ...read, slots: read.slots.filter((x) => x.kind !== 'testnetMock') };
  if (!standing.read.incomplete && standing.slots.every((x) => x.askability !== 'unread')) {
    keptStandings.set(key, { at, standing });
  }
  return standing;
}

/** Whether some real sale contract is listed, or may be: an unread or unnamed
 *  one counts (#2480 r6, r8). */
function hasSaleRoute(standing: RosterStanding): boolean {
  return standing.read.incomplete || standing.slots.length > 0 || standing.read.unrecognized > 0;
}

/** What every asset's measurement on one network shares. */
interface RouteMeasure {
  readonly env: Env;
  readonly chainId: number;
  readonly diamond: Address;
  /** The keeper EOA, when configured: 0x is asked only with an origin. */
  readonly txOrigin: Address | undefined;
  readonly slippageBps: bigint;
  readonly sizesPad: readonly [bigint, bigint, bigint, bigint];
  /** The Diamond's quote tokens; null when they could not be read. */
  readonly paa: readonly Address[] | null;
}

/**
 * The highest tier (0..3) whose test size some sale route takes within the
 * allowed slippage, over the Diamond's quote tokens; at least 1 if the
 * smallest size clears, `0` if it does not or the asset has no price. `null`
 * when there is no evidence: the list of sale contracts or of quote tokens was
 * not read, or no route quoted at any size. The questions are asked in
 * `routeDepth.ts`'s order, which stops at the first answer that decides.
 */
async function routeTierOf(
  m: RouteMeasure,
  client: PublicClient,
  asset: Address,
  /** What is known of `tokens` this run, the asset and the quote tokens. */
  factsOf: (token: Address) => TokenFacts | undefined,
  standing: RosterStanding | null,
): Promise<number | null> {
  if (standing === null) return null;
  // A fully read roster with no REAL venue enabled is not missing evidence:
  // no market a liquidation could sell into is listed, so the asset tiers at
  // 0, the immediate-demotion direction, rather than keeping whatever tier
  // it had (#2480 r6, r8). "Real" is every enabled adapter except the
  // testnet mock (already filtered out of `slots`), counting ones this keeper
  // cannot name. A real venue that is listed but cannot be asked from here
  // (no key, say) is an unknown, not an absence, and stays `null` with any
  // other evidence that could not be gathered.
  if (!hasSaleRoute(standing)) return 0;
  if (m.paa === null) return null;
  const own = factsOf(asset);
  if (!own?.price) return 0; // not Liquid per the oracle ⇒ untierable
  const amounts = m.sizesPad.map((size) => (size === 0n ? 0n : baseUnitsForSizePad(size, own.price!.price, own.price!.feedDec, own.decimals)));
  const quotes = m.paa.flatMap((token) => {
    const f = token.toLowerCase() === asset.toLowerCase() ? undefined : factsOf(token);
    return f?.price ? [{ token, price: f.price, decimals: f.decimals }] : [];
  });
  let assetPrice = own.price;

  /** One quote as a size's answer: realized against oracle, both in PAD, so
   *  the tokens' decimals cancel. */
  const judge = (amount: bigint, out: bigint, quote: (typeof quotes)[number]): SizeAnswer => {
    const sold = padValueScaled(amount, assetPrice.price, assetPrice.feedDec, own.decimals);
    const bought = padValueScaled(out, quote.price.price, quote.price.feedDec, quote.decimals);
    if (sold === 0n) return { quoted: true, best: -1n };
    return { quoted: true, best: bought >= sold ? 0n : ((sold - bought) * BPS) / sold };
  };

  const askable = standing.slots.filter((x) => x.askability === 'askable');
  const poolsListed = askable.some((x) => x.kind === 'univ3');
  const services = askable.filter((x) => x.kind === 'zeroex' || x.kind === 'oneinch');

  const routes: DepthRoutes = {
    async pools(sizes) {
      const asked = sizes.flatMap((size) => (amounts[size] === 0n ? [] : quotes.map((quote) => ({ size, quote }))));
      if (!poolsListed || asked.length === 0) return sizes.map(() => NO_QUOTE);
      const { outputs, beside } = await quotePools(
        client,
        m.chainId,
        asset,
        asked.map(({ size, quote }) => ({ buy: quote.token, amount: amounts[size] })),
        [asset, ...quotes.map((q) => q.token)].map((t) => priceRead(m.diamond, t)),
      );
      // A price that did not answer here stays the run's own, seconds old.
      assetPrice = priceOf(beside[0]) ?? assetPrice;
      quotes.forEach((q, i) => (q.price = priceOf(beside[i + 1]) ?? q.price));
      return sizes.map((size) =>
        asked.reduce<SizeAnswer>((best, a, i) => {
          const out = outputs[i];
          return a.size !== size || out === null ? best : betterOf(best, judge(amounts[size], out, a.quote));
        }, NO_QUOTE),
      );
    },
    async outside(size, clears) {
      let best = NO_QUOTE;
      if (services.length === 0 || amounts[size] === 0n) return best;
      for (const quote of quotes) {
        if (clears(best)) break;
        try {
          // eslint-disable-next-line no-await-in-loop
          const res = await orchestrateServerQuotes(
            m.env,
            client,
            {
              chainId: m.chainId,
              sellToken: asset,
              buyToken: quote.token,
              sellAmount: amounts[size],
              diamond: m.diamond,
              txOrigin: m.txOrigin,
              slippageBps: Number(m.slippageBps),
            },
            { ...standing, slots: services },
          );
          if (res.ranked.length > 0) best = betterOf(best, judge(amounts[size], res.ranked[0].expectedOutput, quote));
        } catch {
          // Not answered: the size stays without this quote.
        }
      }
      return best;
    },
  };
  return settleStep(routes, m.slippageBps);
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
 * Each (chain, asset, hour)'s reading minutes, drawn at random the first time
 * the pass sees it, so the times cannot be foretold inside the hour (PRC-528),
 * and what this process sent for it. Kept in the process: a restart draws
 * again, which only makes the times less predictable, and forgets its sends,
 * which at most costs one more reading.
 */
interface HourReadings {
  readonly draw: ReadingDraw;
  sends: ReadingSends;
}
const hourReadings = new Map<string, HourReadings>();

/** `key`'s reading record for `hour`, drawing it on first sight; the
 *  previous hours' records are dropped. */
export function hourReadingsFor(key: string, hour: number, random: () => number): HourReadings {
  const k = `${key}:${hour}`;
  let r = hourReadings.get(k);
  if (r === undefined) {
    for (const old of hourReadings.keys()) {
      if (Number(old.slice(old.lastIndexOf(':') + 1)) < hour) hourReadings.delete(old);
    }
    r = { draw: drawReadingMinutes(random), sends: NO_READING_SENDS };
    hourReadings.set(k, r);
  }
  return r;
}

/** Test seam: forget every hour's draw and sends. */
export function resetHourReadings(): void {
  hourReadings.clear();
  noVerdictSettled.clear();
  privateRouteAlertCleared.clear();
  bookTurns.clear();
  firstStepSeen.clear();
}

/** Each (chain, asset)'s last hour whose no-verdict alert is settled: the
 *  alert is assessed once an hour, when the hour before has ended. */
const noVerdictSettled = new Map<string, number>();

/** The ops alert's repeat for a network where readings cannot go privately:
 *  every six hours while it lasts. */
const PRIVATE_ROUTE_ALERT_REPEAT_SEC = 6 * 3600;

/** The chains whose no-private-route alert this process has resolved since it
 *  last posted one, so a chain whose readings go privately clears the record
 *  once, not every run. */
const privateRouteAlertCleared = new Set<number>();

/** `CONFIDENCE_EXTRA_ASSETS`'s assets for `chainId`: a comma list whose
 *  entries are `0xaddress` (every chain) or `chainId:0xaddress` (that chain
 *  only). An entry of neither shape is returned in `refused`, never guessed. */
export function extraConfidenceAssets(raw: string | undefined, chainId: number): { assets: Address[]; refused: string[] } {
  const assets: Address[] = [];
  const refused: string[] = [];
  for (const entry of (raw ?? '').split(',').map((e) => e.trim())) {
    if (entry === '') continue;
    const m = /^(?:([1-9][0-9]*):)?(0x[0-9a-fA-F]{40})$/.exec(entry);
    if (m === null) refused.push(entry);
    else if (m[1] === undefined || Number(m[1]) === chainId) assets.push(m[2] as Address);
  }
  return { assets, refused };
}

/** A well-formed, non-zero address. */
function realAsset(a: string): a is Address {
  return /^0x[0-9a-fA-F]{40}$/.test(a) && a.toLowerCase() !== zeroAddress;
}

/** The assets named in `CONFIDENCE_EXTRA_ASSETS` for `chainId`; an entry of
 *  neither shape is counted in the log. */
function namedAssets(env: Env, chainId: number): Address[] {
  const { assets, refused } = extraConfidenceAssets(env.CONFIDENCE_EXTRA_ASSETS, chainId);
  if (refused.length > 0) {
    console.error(
      `[keeper] liq-confidence CONFIDENCE_EXTRA_ASSETS: ${refused.length} entr${refused.length === 1 ? 'y is' : 'ies are'} neither 0xaddress nor chainId:0xaddress and not read`,
    );
  }
  return assets.filter(realAsset);
}

/** The ERC-20 assets, lent and taken as collateral, of the chain's open offers
 *  and of its active Auto-lend slots whose owner's lending balance covers the
 *  slot's smallest fill (the indexer's record). An asset must be read before
 *  its first loan, since a tier is earned over days. Offers and slots are read
 *  apart, so one that fails leaves the other's assets covered. */
export async function bookAssets(env: Env, chainId: number): Promise<Address[]> {
  const out: string[] = [];
  const add = async (what: string, sql: string): Promise<void> => {
    try {
      const rows = await env.DB.prepare(sql).bind(chainId).all<{ asset: string }>();
      for (const r of rows.results ?? []) out.push(r.asset);
    } catch (err) {
      console.error(`[keeper] liq-confidence chain=${chainId} ${what} unreadable: ${redactedError(err, { stack: false }).slice(0, 200)}`);
    }
  };
  await add(
    'open offers',
    `SELECT collateral_asset AS asset FROM offers
       WHERE chain_id = ?1 AND status = 'active' AND is_stub = 0 AND collateral_asset_type = 0
     UNION
     SELECT lending_asset AS asset FROM offers
       WHERE chain_id = ?1 AND status = 'active' AND is_stub = 0 AND asset_type = 0
     UNION
     -- A basket offer's collateral is in its legs (#4537).
     SELECT g.asset AS asset FROM collateral_legs g
       JOIN offers o ON o.chain_id = g.chain_id AND o.offer_id = g.holder_id
       WHERE g.chain_id = ?1 AND g.holder_kind = 'offer' AND o.status = 'active' AND o.is_stub = 0`,
  );
  // Amounts are whole-number strings with no leading zero, so the longer is
  // the larger and equal lengths compare as text. A basket slot's own
  // collateral column is the zero address, dropped below; the assets it
  // accepts are its rows in basket_slot_assets.
  await add(
    'Auto-lend slots',
    `WITH funded AS (
       SELECT s.owner, s.lending_asset, s.collateral_asset, s.slot FROM auto_lend_slot s
         JOIN lending_balance b ON b.chain_id = s.chain_id AND b.owner = s.owner AND b.lending_asset = s.lending_asset
         WHERE s.chain_id = ?1 AND s.active = 1 AND b.balance != '0'
           AND (LENGTH(b.balance) > LENGTH(COALESCE(s.min_fill, '0'))
             OR (LENGTH(b.balance) = LENGTH(COALESCE(s.min_fill, '0')) AND b.balance >= COALESCE(s.min_fill, '0')))
     )
     SELECT lending_asset AS asset FROM funded
     UNION
     SELECT collateral_asset AS asset FROM funded
     UNION
     SELECT a.asset AS asset FROM basket_slot_assets a
       JOIN funded f ON f.owner = a.owner AND f.lending_asset = a.lending_asset AND f.slot = a.slot
         AND f.collateral_asset = '${zeroAddress}'
       WHERE a.chain_id = ?1`,
  );
  return out.filter(realAsset);
}

/** The time at depth of a first step when the chain's setting did not read
 *  (PRM-064's default). */
const DEFAULT_FIRST_STEP_HOURS = 24;

/** How long one turn of the book's assets lasts: twice the time at depth, the
 *  window a step's clearing hours must all fall in (PRC-521). A shorter turn
 *  would spread an asset's readings too thin for it ever to earn a step. */
export function bookTurnHours(chainId: number, firstStepHours: number | null): number {
  if (firstStepHours !== null && firstStepHours > 0) firstStepSeen.set(chainId, firstStepHours);
  return 2 * (firstStepSeen.get(chainId) ?? DEFAULT_FIRST_STEP_HOURS);
}

/** Each chain's time at depth as last read, so a run that cannot read it does
 *  not start another turn. */
const firstStepSeen = new Map<number, number>();

/** Each chain's book assets of this turn (lower-case keys), and the hour they
 *  were last checked against the book. */
const bookTurns = new Map<number, { turn: number; hour: number; taken: Set<string> }>();

/**
 * Which of `candidates`, the assets only the book names, are covered now: at
 * most MAX_BOOK_ASSETS distinct ones, each for a whole turn of `turnHours`
 * ({@link bookTurnHours}), then the next ones along the list. An asset that
 * leaves the book keeps its place until the hour ends, so that a book that
 * changes minute by minute cannot widen what an hour spends; one that arrives
 * takes a free place if there is one.
 */
export function bookTurn(
  chainId: number,
  candidates: readonly Address[],
  nowMs: number,
  turnHours: number,
): { covered: Address[]; waiting: number } {
  const hour = Math.floor(nowMs / 3_600_000);
  const turn = Math.floor(hour / turnHours);
  const sorted = [...candidates].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  let t = bookTurns.get(chainId);
  if (t === undefined || t.turn !== turn) {
    bookTurns.set(chainId, (t = { turn, hour, taken: new Set() }));
  } else if (t.hour !== hour) {
    const onBook = new Set(sorted.map((a) => a.toLowerCase()));
    for (const k of t.taken) if (!onBook.has(k)) t.taken.delete(k);
    t.hour = hour;
  }
  const { picked, deferred } = pickBatch(sorted, turn, MAX_BOOK_ASSETS);
  for (const a of [...picked, ...deferred]) {
    if (t.taken.size >= MAX_BOOK_ASSETS) break;
    t.taken.add(a.toLowerCase());
  }
  const covered = sorted.filter((a) => t.taken.has(a.toLowerCase()));
  return { covered, waiting: sorted.length - covered.length };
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
  const measure: RouteMeasure = {
    env,
    chainId: chain.id,
    diamond,
    txOrigin,
    slippageBps: cfg.slippageBps,
    sizesPad: cfg.sizesPad,
    paa: cfg.paa,
  };

  // Discovery reads before anything is quoted or sent, so it stops at the
  // read cutoff (#2572 r8, rule 3) and the assets it found are still evaluated.
  const { assets: loanAssets, cutShort, unread } = await loanAssetsNow(client, chain.id, diamond, run, readCutoffMs(deadlineMs));
  if (cutShort) {
    console.log(
      `[keeper] liq-confidence chain=${chain.name} read cutoff reached during asset discovery; evaluating the ${loanAssets.length} asset(s) known, the rest of the book next run`,
    );
  }
  if (unread > 0) {
    console.warn(`[keeper] liq-confidence chain=${chain.name} ${unread} active loan(s) did not answer; an asset only they name is not read this run`);
  }
  // Three groups, in this order on every run, each from a start that moves
  // each run (#2572 r5, rule 2), so a run the deadline or the submit cap cuts
  // short leaves out the book's assets first, and a different end of a group
  // each time.
  const seen = new Set<string>();
  const fresh = (list: readonly Address[]): Address[] =>
    list.filter((a) => {
      const k = a.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  const named = fresh(namedAssets(env, chain.id));
  // The cap's own turn moves by a whole batch each run, so an asset past it is
  // reached on one of the next runs.
  const loans = fresh(pickBatch(loanAssets, run, MAX_ASSETS_PER_TICK).picked);
  // The chain's confidence settings, asked once a run; null when unread.
  let tierConfig: Promise<{ firstStepHours: number; lossHours: number } | null> | undefined;
  const tierConfigOnce = () =>
    (tierConfig ??= client
      .readContract({ address: diamond, abi: RELAY_ABI, functionName: 'getConfidenceTierConfig' })
      .then(
        (c) => {
          const { firstStepHours, lossHours } = c as { firstStepHours: number; lossHours: number };
          return { firstStepHours: Number(firstStepHours), lossHours: Number(lossHours) };
        },
        () => null,
      ));
  const bookList = fresh(await bookAssets(env, chain.id));
  // The turn's length matters only when the book has more than one turn holds.
  // It is asked before anything is read or sent for the named and the loans'
  // assets, so it stops at the read cutoff like the discovery above.
  const firstStepHours =
    bookList.length > MAX_BOOK_ASSETS
      ? await settleBy(tierConfigOnce().then((c) => c?.firstStepHours ?? null), readCutoffMs(deadlineMs), () => null)
      : null;
  const turnHours = bookTurnHours(chain.id, firstStepHours);
  const book = bookTurn(chain.id, bookList, Date.now(), turnHours);
  if (book.waiting > 0) {
    console.log(
      `[keeper] liq-confidence chain=${chain.name} ${book.waiting} asset(s) named only by an offer or a slot wait for a later turn (${MAX_BOOK_ASSETS} at once, ${turnHours} hours a turn)`,
    );
  }
  const assets = [named, loans, book.covered].flatMap((group) => rotate(group, run));
  if (assets.length === 0) return;

  // One cache for this chain — see the TickCache note for what outlives the run.
  const cache = newTickCache(chain.id);
  let submits = 0;

  /** Send `fn`; true once a hash came back. */
  const send = async (fn: 'recordReading' | 'callStep' | 'holdTier', args: readonly unknown[], said: string, on: SendContext = ctx!): Promise<boolean> => {
    if (submits >= MAX_SUBMITS_PER_TICK) {
      console.log(`${said}; not sent: submit cap reached`);
      return false;
    }
    try {
      const hash = await sendChecked(on, { address: diamond, abi: RELAY_ABI, functionName: fn, args });
      submits += 1;
      console.log(`${said}; ${fn} tx=${hash}`);
      return true;
    } catch (err) {
      if (fn === 'recordReading' && revertName(err) === 'NoPoolToRead') {
        // PRC-549, or a price that cannot be read: nothing to record, and
        // nothing was sent.
        console.log(`${said}; not sent: no pool of this asset can be read now (a price is unreadable, or no pool keeps an average record)`);
        return false;
      }
      // Not sent, or not known to be: the next run reads the chain again.
      reportSendError(`${said}; ${fn}`, err, `failed: ${redactedError(err, { stack: false }).slice(0, 250)}`);
      return false;
    }
  };

  // PRC-528: on a network whose pending transactions are public, a reading
  // goes only by the chain's private route, never by a public one. `unseen`
  // is null where pending transactions are not public (the chain's own route).
  const unseen = mustSendUnseen(chain.id) ? unseenSendRoute(chain.id) : null;
  let unseenRefused = 0;

  // #4450: the no-verdict alert, beside the asset loop in the alert queue.
  const noVerdictArmed = flagOn(env.CONFIDENCE_NO_VERDICT_ALERT_ENABLED);
  const noVerdict = (asset: Address, view: Pick<ConfidenceView, 'held' | 'heldLapseAt' | 'lapsed'>, nowSec: number): void => {
    const settledKey = `${chain.id}:${asset.toLowerCase()}`;
    const lastEnded = Math.floor(nowSec / 3600) - 1;
    if (noVerdictSettled.get(settledKey) === lastEnded) return;
    alertQueue = alertQueue.then(async () => {
      if (Date.now() > alertStartCutoffMs(deadlineMs)) {
        alertsLeft += 1;
        return;
      }
      const loss = await settleBy(tierConfigOnce().then((c) => c?.lossHours ?? null), alertStopMs(deadlineMs), () => null);
      if (loss === null) {
        console.log(`[keeper] liq-confidence chain=${chain.name} asset=${asset.toLowerCase()} no-verdict alert: the loss hours could not be read; next run`);
        return;
      }
      const deps: NoVerdictDeps = {
        readHour: async (hour) =>
          toConfidenceHour(
            (await client.readContract({
              address: diamond,
              abi: RELAY_ABI,
              functionName: 'getConfidenceHour',
              args: [asset, BigInt(hour)],
            })) as readonly unknown[],
          ),
        isOpen: async (key) => (await getOpsAlert(env.KEEPER_DB, key)) !== null,
        send: (key, text, interval) => sendOpsAlert(env, key, text, interval, Math.floor(Date.now() / 1000), chain.id),
        resolve: (key) => resolveOpsAlert(env, key),
      };
      const r = await runNoVerdictAlert(deps, {
        chainName: chain.name,
        chainId: chain.id,
        asset,
        held: view.held,
        lossHours: loss,
        heldLapseAt: view.heldLapseAt,
        lapsed: view.lapsed,
        nowSec,
      }, alertStopMs(deadlineMs));
      if (r.settled) noVerdictSettled.set(settledKey, lastEnded);
      console.log(`[keeper] liq-confidence chain=${chain.name} asset=${asset.toLowerCase()} ${r.note}`);
    });
  };

  // Every asset's tier record in one request, and every price a judgement needs
  // in another.
  const views = await readConfidenceViews(client, diamond, assets);
  const judgedAssets = assets.filter((a) => views.has(a) && hasHoldToJudge(views.get(a)!));
  const factsFor = async (on: PublicClient, of: readonly Address[]): Promise<(t: Address) => TokenFacts | undefined> => {
    const tokens = [...new Map([...of, ...(cfg.paa ?? [])].map((t) => [t.toLowerCase(), t])).entries()];
    const facts = await readTokenFacts(on, diamond, tokens.map(([, t]) => t), cache);
    const byKey = new Map(tokens.map(([k], i) => [k, facts[i]]));
    return (t) => byKey.get(t.toLowerCase());
  };
  const standing = judgedAssets.length > 0 ? await measuredStanding(env, client, chain.id, diamond, txOrigin, 'remembered') : null;
  const facts = standing === null || !hasSaleRoute(standing) ? () => undefined : await factsFor(client, judgedAssets);

  /** The routes' step and the outside sources for one asset, over `on`. The
   *  sources are read only when the routes reach the top tier, the one step
   *  they can hold back. */
  const look = async (on: PublicClient, asset: Address, of: typeof facts, with_: RosterStanding | null) => {
    const routeTier = await routeTierOf(measure, on, asset, of, with_);
    const readings = routeTier === MAX_TIER ? await readOutsideSources(env, chain.id, asset) : [];
    return { routeTier, readings, holding: holdingSources(readings) };
  };
  const holdFor = (v: ConfidenceView, l: Pick<HoldJudgement, 'routeTier' | 'holding'>) =>
    hasHoldToJudge(v) ? holdDecision(v, l.routeTier, l.holding.length > 0, Math.floor(Date.now() / 1000)) : null;

  for (const asset of assets) {
    if (Date.now() >= deadlineMs) {
      console.log(`[keeper] liq-confidence chain=${chain.name} run deadline reached; remaining assets left for the next run`);
      break;
    }
    const key = asset.toLowerCase();
    let view = views.get(asset);
    if (view === undefined) continue;
    const nowSec = Math.floor(Date.now() / 1000);
    const head =
      `[keeper] liq-confidence chain=${chain.name} asset=${key} held=${view.held} reads=${view.readsAs} ` +
      `proven=${view.proven} counted=${view.counted}/${view.needed}`;

    // 1. The hour's two readings (PRC-528, PRM-116), at the drawn minutes.
    const hourRec = hourReadingsFor(`${chain.id}:${key}`, Math.floor(nowSec / 3600), random);
    const which = readingStep(view.lastReadingAt, nowSec, hourRec.draw, hourRec.sends);
    if (which !== null) {
      const said = `${head}: ${which} reading of the hour`;
      if (readingBlocker !== null) console.log(`${said} due (not sent: ${readingBlocker})`);
      else if (unseen !== null && 'refused' in unseen) {
        console.log(`${said} due (not sent: ${unseen.refused}; a reading never goes by a public route here, PRC-528)`);
        unseenRefused += 1;
      } else {
        const sentAt = Math.floor(Date.now() / 1000);
        // PRC-528: a listed test network with no private route sends in the
        // open, and says so in the line it logs; everywhere else an unseen
        // send goes only by the private route.
        const sent =
          unseen === null
            ? await send('recordReading', [asset], said)
            : 'how' in unseen && unseen.how === 'open-testnet'
              ? await send('recordReading', [asset], `${said} (in the open on a test network, PRC-528)`)
              : await withPrivateOnly('a confidence reading', () => send('recordReading', [asset], `${said} (private route)`));
        if (sent) {
          hourRec.sends = {
            lastSentSec: sentAt,
            secondSentSec: which === 'second' ? sentAt : hourRec.sends.secondSentSec,
          };
        }
      }
    }
    // The hours with no verdict on the held step (PRC-554), once an hour.
    if (noVerdictArmed) noVerdict(asset, view, nowSec);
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
    // The first look decides whether a hold is due. When one is and it can be
    // sent, all of it is asked again before anything is signed: one provider
    // for the measurement, the gate and the send (#4921), the sale contracts
    // and prices read anew. The chain cannot check what the hold rests on, so
    // it is judged on the tier record read at one block after the last quote.
    // The route prices are not read again there: they size the quotes, and a
    // hold can only lower the tier the asset reads.
    let judged: HoldJudgement;
    const say = (l: Pick<HoldJudgement, 'routeTier' | 'readings'>): string => {
      const outside = l.readings.length
        ? ' outside=' + l.readings.map((r) => `${MARKET_DATA_SETTINGS[r.source].name}:${r.asked ? r.answer : 'not asked'}`).join(',')
        : '';
      return `${head} routes=${l.routeTier ?? 'unanswered'}${outside}`;
    };
    try {
      const first = await look(client, asset, facts, standing);
      judged = { view, ...first };
      const due = holdFor(view, first);
      if (due === null) console.log(`${say(first)} (hold unchanged)`);
      else if (holdBlocker !== null) console.log(`${say(first)}; would hold at ${due.tier} (${due.why}; not sent: ${holdBlocker})`);
      else {
        const cutoffMs = readCutoffMs(deadlineMs);
        judged = await withAttempt(ctx as SendContext, { cutoffMs }, async (on): Promise<HoldJudgement> => {
          await boundedCall(cutoffMs, 'the opening head', () => openingHead(on.client));
          const sale = await measuredStanding(env, on.client, chain.id, diamond, txOrigin, 'fresh');
          const again = await look(on.client, asset, await factsFor(on.client, [asset]), sale);
          const now = await readConfidenceView(gateOf(on.client), diamond, asset);
          const target = holdFor(now, again);
          if (target === null) console.log(`${say(again)} (hold unchanged)`);
          else await send('holdTier', [asset, target.tier, target.reason], `${say(again)}; hold at ${target.tier} (${target.why})`, on);
          return { view: now, ...again };
        });
      }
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
  // PLT-123: readings this network could not send privately, said once a
  // run and posted to the ops chat (every six hours while it lasts).
  if (unseenRefused > 0 && unseen !== null && 'refused' in unseen) {
    const line =
      `Confidence readings on ${chain.name}(${chain.id}) are not sent: ${unseen.refused}. ` +
      `A reading on a network whose pending transactions are public goes only by a private route (PRC-528); ` +
      `${unseenRefused} reading(s) were due this run. Steps are not earned while readings stop, and held ` +
      `steps lapse after the confidence age.`;
    console.warn(`[keeper] liq-confidence ${line}`);
    privateRouteAlertCleared.delete(chain.id);
    // Bounded like every other alert here: a send still running at the
    // pass's alert stop is cut, and the next run (still refused) sends again.
    alertQueue = alertQueue.then(async () => {
      if (Date.now() > alertStartCutoffMs(deadlineMs)) return;
      await settleBy(
        sendOpsAlert(env, `confidence-reading-no-private-route:${chain.id}`, line, PRIVATE_ROUTE_ALERT_REPEAT_SEC, Math.floor(Date.now() / 1000), chain.id),
        alertStopMs(deadlineMs),
        () => undefined,
      );
    });
  } else if (unseen !== null && !('refused' in unseen) && !privateRouteAlertCleared.has(chain.id)) {
    // The route is back: clear the alert once. The chain is marked cleared
    // only when the clear finished inside the pass's alert stop and the record
    // was actually removed, so a clear the deadline cut, one never started and
    // one the database refused are all tried again next run.
    const chainId = chain.id;
    const key = `confidence-reading-no-private-route:${chainId}`;
    alertQueue = alertQueue.then(async () => {
      if (Date.now() > alertStartCutoffMs(deadlineMs)) return;
      const done = await settleBy(
        resolveOpsAlertConfirmed(env, key),
        alertStopMs(deadlineMs),
        () => false,
      );
      if (done) privateRouteAlertCleared.add(chainId);
    });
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
    `this pass records two readings an hour per covered asset at minutes drawn at random, the second ` +
    `at least ${READING_GAP_SEC / 60} minutes after the first landed, only by a private route where pending ` +
    `transactions are public (skipped and alerted without one), calls steps ` +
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
