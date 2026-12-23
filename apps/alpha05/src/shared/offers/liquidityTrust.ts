/**
 * #4077 — a token's trust badge from the platform's own measurement, never
 * from an outside list (owner decision 2026-11-29). The badge reads two
 * figures the protocol keeps on chain:
 *
 * - the liquidity tier (`OracleFacet.getLiquidityTier`, 0 to 3): the largest
 *   of the configured sale sizes a simulated sell of the token absorbs within
 *   the configured slippage, or 0 when the token is not liquid at all;
 * - the confidence tier (`ConfidenceTierFacet.confidenceCap`, 0 to 3): the
 *   tier the chain has proven from its own hourly readings (#4083), starting
 *   at 0 and stepping up one tier at a time; a keeper hold or a governance
 *   lowering can only lower it.
 *
 * A new loan uses the lower of the two (`getEffectiveLiquidityTier`). The
 * sizes and the slippage are read from `getDepthTierConfigBundle`, so the
 * badge states the measurement behind its tier rather than a label alone.
 * Tier 0 is no depth tier. Whether the token is then valued at all is a
 * separate answer, the shared asset class (`readOpeningClass`): an illiquid
 * token counts as nothing for a loan, a liquid one at tier 0 is still
 * priced under the terms set for tier 0, and one whose price sources
 * disagree is distrusted, which is no answer at all, never a zero.
 *
 * Outside market-size rankings are an optional extra line, shown only where
 * a source's list is stored and fresh (`rankShown`); without one nothing is
 * said about rank.
 */
import type { Abi, PublicClient } from 'viem';
import { ConfidenceTierFacetABI, ConfigFacetABI } from '@vaipakam/contracts/abis';
import { readOpeningClass, type AssetClass } from './assets';
import { ORACLE } from './reads';
import type { AssetRankings, RankingSource, SourceRank, SourceState } from './trust';

type Hex = `0x${string}`;

const CONFIG = ConfigFacetABI as Abi;
const CONFIDENCE = ConfidenceTierFacetABI as Abi;

/** The highest liquidity tier the protocol measures. */
export const MAX_LIQUIDITY_TIER = 3;

/** A stored list older than this is not shown: the lists refresh daily, so
 *  two days allows one missed refresh. */
export const RANK_FRESH_SECONDS = 2 * 24 * 60 * 60;

/** The sizes are stored as whole numeraire units times 1e6
 *  (`getDepthTierConfigBundle`'s "PAD × 1e6"). */
const PAD_SCALE = 1_000_000n;

export interface LiquidityTrust {
  /** 0..3, the on-chain measurement. */
  tier: number;
  /** 0..3, the tier the chain has proven (0 until a first step is earned). */
  confidence: number;
  /** What a new loan uses: the lower of the two, 0 when not liquid. */
  effective: number;
  /** Whether this network applies the tier-based limits to a new loan
   *  (`getDepthTierConfigBundle`'s enabled flag). Off, the tier is still
   *  measured, but the per-tier admission limits are skipped, and the badge
   *  says so. */
  tiersEnabled: boolean;
  /** The slippage bound the probes use, in basis points. */
  slippageBps: number;
  /** The protocol's class for the token (`readOpeningClass`): liquid (priced
   *  and valued for a loan), illiquid (worth nothing for a loan) or
   *  distrusted (its price sources disagree, so no value is stated).
   *  Independent of the tier; a liquid token can still be at tier 0. */
  assetClass: AssetClass;
  /** The probe sizes in whole numeraire units: below tier 1, then tiers 1-3. */
  floorSize: bigint;
  tierSizes: readonly [bigint, bigint, bigint];
}

/** Reads the badge's facts (at the latest block: the asset class read has
 *  no block parameter, so neither do the others). */
export async function readLiquidityTrust(c: PublicClient, diamond: Hex, asset: Hex): Promise<LiquidityTrust> {
    const [tier, confidence, bundle, assetClass] = await Promise.all([
    c.readContract({ address: diamond, abi: ORACLE as Abi, functionName: 'getLiquidityTier', args: [asset] }) as Promise<number | bigint>,
    c.readContract({ address: diamond, abi: CONFIDENCE, functionName: 'confidenceCap', args: [asset] }) as Promise<number | bigint>,
    c.readContract({ address: diamond, abi: CONFIG, functionName: 'getDepthTierConfigBundle' }) as Promise<readonly unknown[]>,
    readOpeningClass(c, diamond, asset),
  ]);
  return liquidityTrustFrom(Number(tier), Number(confidence), bundle, assetClass);
}

/** Shapes the four answers; refuses a tier outside the protocol's range. */
export function liquidityTrustFrom(tier: number, confidence: number, bundle: readonly unknown[], assetClass: AssetClass): LiquidityTrust {
  if (!Number.isInteger(tier) || tier < 0 || tier > MAX_LIQUIDITY_TIER) throw new Error(`The protocol answered liquidity tier ${tier}, outside 0 to ${MAX_LIQUIDITY_TIER}.`);
  if (!Number.isInteger(confidence) || confidence < 0 || confidence > MAX_LIQUIDITY_TIER) throw new Error(`The protocol answered confidence tier ${confidence}, outside 0 to ${MAX_LIQUIDITY_TIER}.`);
  const n = (i: number) => {
    const v = bundle[i];
    if (typeof v !== 'bigint') throw new Error('The protocol’s tier settings could not be read.');
    return v;
  };
  const enabled = bundle[0];
  if (typeof enabled !== 'boolean') throw new Error('The protocol’s tier settings could not be read.');
  const effective = Math.min(tier, confidence);
  return {
    tier,
    confidence,
    effective,
    assetClass,
    tiersEnabled: enabled,
    slippageBps: Number(n(1)),
    floorSize: n(4) / PAD_SCALE,
    tierSizes: [n(5) / PAD_SCALE, n(6) / PAD_SCALE, n(7) / PAD_SCALE],
  };
}

/** The sale size a tier stands for. A tier from 1 up is that tier's own
 *  size, which every probe up to it cleared. Tier 0 is the tier 1 size as an
 *  upper bound: the asset failed the floor probe or the tier 1 probe, and the
 *  protocol does not say which, so all that is known is that some sale of at
 *  most this size moved the price past the slippage bound (or there is no
 *  price). */
export function tierSize(t: LiquidityTrust): bigint {
  return t.tier === 0 ? t.tierSizes[0] : t.tierSizes[t.tier - 1]!;
}

/** Whether a source's stored list may be shown at `nowSeconds`: it exists
 *  and is fresh. A stale or missing list says nothing about rank. */
export function rankShown(state: SourceState, nowSeconds: number): boolean {
  return state.listFetchedAt !== null && nowSeconds - state.listFetchedAt <= RANK_FRESH_SECONDS;
}

/** The sources whose lists may be shown now, in display order. */
export function shownSources(sources: Record<RankingSource, SourceState>, nowSeconds: number): RankingSource[] {
  return (Object.keys(sources) as RankingSource[]).filter((s) => rankShown(sources[s], nowSeconds));
}

/** The rankings with only the shown sources left in, so the warnings that
 *  compare lists (a possible copy, lists disagreeing) never rest on a stale
 *  or missing one. */
export function freshRankings(r: AssetRankings, nowSeconds: number): AssetRankings | null {
  const shown = new Set(shownSources(r.sources, nowSeconds));
  if (shown.size === 0) return null;
  const none: SourceState = { listFetchedAt: null, lastRun: null };
  const sources = Object.fromEntries((Object.keys(r.sources) as RankingSource[]).map((s) => [s, shown.has(s) ? r.sources[s] : none])) as Record<RankingSource, SourceState>;
  const byAddress = new Map<string, Partial<Record<RankingSource, SourceRank>>>();
  for (const [address, ranks] of r.byAddress) {
    const kept: Partial<Record<RankingSource, SourceRank>> = {};
    for (const s of Object.keys(ranks) as RankingSource[]) if (shown.has(s)) kept[s] = ranks[s];
    if (Object.keys(kept).length > 0) byAddress.set(address, kept);
  }
  return { chainId: r.chainId, sources, byAddress };
}
