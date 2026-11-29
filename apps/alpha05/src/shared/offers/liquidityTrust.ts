/**
 * #4077 — a token's trust badge from the platform's own measurement, never
 * from an outside list (owner decision 2026-11-29). The badge reads two
 * figures the protocol keeps on chain:
 *
 * - the liquidity tier (`OracleFacet.getLiquidityTier`, 0 to 3): the largest
 *   of the configured sale sizes a simulated sell of the token absorbs within
 *   the configured slippage, or 0 when the token is not liquid at all;
 * - the confidence tier (`ConfigFacet.getKeeperTier`, 1 to 3): what the
 *   keeper's off-chain confidence check has confirmed so far, starting at 1.
 *
 * A new loan uses the lower of the two (`getEffectiveLiquidityTier`). The
 * sizes and the slippage are read from `getDepthTierConfigBundle`, so the
 * badge states the measurement behind its tier rather than a label alone.
 * Tier 0 is no depth tier. Whether the token is then valued at all is a
 * separate answer (`checkLiquidity`): an illiquid token counts as nothing for
 * a loan, while a liquid one at tier 0 is still priced, under the terms set
 * for tier 0.
 *
 * Outside market-size rankings are an optional extra line, shown only where
 * a source's list is stored and fresh (`rankShown`); without one nothing is
 * said about rank.
 */
import type { Abi, PublicClient } from 'viem';
import { ConfigFacetABI } from '@vaipakam/contracts/abis';
import { ORACLE } from './reads';
import type { AssetRankings, RankingSource, SourceRank, SourceState } from './trust';

type Hex = `0x${string}`;

const CONFIG = ConfigFacetABI as Abi;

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
  /** 1..3, the keeper's confirmation (meaningful only with a tier above 0). */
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
  /** Whether the protocol counts the token as liquid (`checkLiquidity`):
   *  priced and valued for a loan. Independent of the tier; a liquid token
   *  can still be at tier 0. */
  liquid: boolean;
  /** The probe sizes in whole numeraire units: below tier 1, then tiers 1-3. */
  floorSize: bigint;
  tierSizes: readonly [bigint, bigint, bigint];
}

/** Reads the badge's facts at one block. */
export async function readLiquidityTrust(c: PublicClient, diamond: Hex, asset: Hex, blockNumber?: bigint): Promise<LiquidityTrust> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  const [tier, confidence, bundle, status] = await Promise.all([
    c.readContract({ address: diamond, abi: ORACLE as Abi, functionName: 'getLiquidityTier', args: [asset], ...at }) as Promise<number | bigint>,
    c.readContract({ address: diamond, abi: CONFIG, functionName: 'getKeeperTier', args: [asset], ...at }) as Promise<number | bigint>,
    c.readContract({ address: diamond, abi: CONFIG, functionName: 'getDepthTierConfigBundle', ...at }) as Promise<readonly unknown[]>,
    c.readContract({ address: diamond, abi: ORACLE as Abi, functionName: 'checkLiquidity', args: [asset], ...at }) as Promise<number | bigint>,
  ]);
  return liquidityTrustFrom(Number(tier), Number(confidence), bundle, Number(status));
}

/** `LibVaipakam.LiquidityStatus`: 0 Liquid, 1 Illiquid. */
const LIQUID = 0;
const ILLIQUID = 1;

/** Shapes the four answers; refuses a tier or status outside the protocol's
 *  range. */
export function liquidityTrustFrom(tier: number, confidence: number, bundle: readonly unknown[], status: number): LiquidityTrust {
  if (status !== LIQUID && status !== ILLIQUID) throw new Error(`The protocol answered liquidity status ${status}, neither liquid nor illiquid.`);
  if (!Number.isInteger(tier) || tier < 0 || tier > MAX_LIQUIDITY_TIER) throw new Error(`The protocol answered liquidity tier ${tier}, outside 0 to ${MAX_LIQUIDITY_TIER}.`);
  if (!Number.isInteger(confidence) || confidence < 0 || confidence > MAX_LIQUIDITY_TIER) throw new Error(`The protocol answered confidence tier ${confidence}, outside 0 to ${MAX_LIQUIDITY_TIER}.`);
  const n = (i: number) => {
    const v = bundle[i];
    if (typeof v !== 'bigint') throw new Error('The protocol’s tier settings could not be read.');
    return v;
  };
  const enabled = bundle[0];
  if (typeof enabled !== 'boolean') throw new Error('The protocol’s tier settings could not be read.');
  const effective = tier === 0 ? 0 : Math.min(tier, Math.max(confidence, 1));
  return {
    tier,
    confidence,
    effective,
    liquid: status === LIQUID,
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
