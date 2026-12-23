/**
 * #4077 — what the app says about a pasted token, from the platform's own
 * measure first.
 *
 * THE TIER. The line every pasted token gets is the platform's liquidity
 * tier, read live from the Diamond: the tier its pools measure on chain
 * (`getLiquidityTier`, 0..3, higher is deeper), the platform's confidence
 * cap for the token (`confidenceCap`, 0..3: the tier the chain has proven
 * from its own hourly readings, #4083, so a new token starts at 0 and steps
 * up one tier at a time; a keeper hold or a governance lowering can only
 * lower it), and the tier that applies, the lower of the two
 * (`getEffectiveLiquidityTier`). Tier 0 is a depth reading only: whether a
 * token counts as liquid, and how a default settles, are separate rules, so
 * the line promises neither. It depends on no outside party. A tier that
 * could not be read says so; it is never shown as tier 0.
 *
 * THE RANK. An outside market-size rank is an optional extra line. It comes
 * from the indexer's `GET /assets/rankings` (rows the keeper's rankings pass
 * stores, one source at a time, each behind its own switch), never from the
 * browser calling a market-data provider. A source's rank shows only when
 * that source has a stored list and the list is fresh; with none, nothing is
 * said about rank, and an absent rank is never a warning.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { getJson } from './indexer';
import { isCuratedAsset, needsSecurityCheck } from './tokenSecurity';

type Hex = `0x${string}`;

/** Whether the app lists this token. A fact to show beside a token somebody
 *  else chose; it holds no step back. */
export const isListedToken = isCuratedAsset;

// ── The tier ────────────────────────────────────────────────────────────

export interface LiquidityTiers {
  /** What the token's pools measure on chain, 0..3 (0 = below tier 1). */
  onChain: number;
  /** The platform's confidence cap, 0..3 (0 until the chain proves a tier). */
  confidence: number;
  /** The tier that applies: the lower of the two (0 stays 0). */
  effective: number;
}

/** The three tier reads. Any failure throws, so the caller shows the tier
 *  as unread rather than as a number it does not have. */
export async function readLiquidityTiers(
  read: (functionName: string, args: readonly unknown[]) => Promise<unknown>,
  asset: Hex,
): Promise<LiquidityTiers> {
  const [onChain, confidence, effective] = await Promise.all([
    read('getLiquidityTier', [asset]),
    read('confidenceCap', [asset]),
    read('getEffectiveLiquidityTier', [asset]),
  ]);
  return { onChain: Number(onChain), confidence: Number(confidence), effective: Number(effective) };
}

/** The tier line's shape: what applies, and whether the confidence check
 *  is what holds it below the pools' own measure. */
export type TierStatement =
  | { kind: 'tierZero' }
  | { kind: 'tier'; tier: number; heldBy: { measured: number; confirmed: number } | null };

export function tierStatement(t: LiquidityTiers): TierStatement {
  // Tier 0 from the pools is a depth reading; tier 0 from the confidence cap
  // (no tier proven yet) is not, so it is stated as the cap holding it.
  if (t.onChain === 0) return { kind: 'tierZero' };
  const held = t.confidence < t.onChain ? { measured: t.onChain, confirmed: t.confidence } : null;
  return { kind: 'tier', tier: t.effective, heldBy: held };
}

/** The tiers of a pasted, non-curated token on the read network. */
export function useLiquidityTiers(address: string | undefined) {
  const { readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  return useQuery({
    queryKey: ['liquidityTiers', readChain.chainId, address?.toLowerCase()],
    enabled: publicClient !== undefined && needsSecurityCheck(readChain.chainId, address),
    staleTime: 5 * 60_000,
    retry: 1,
    queryFn: () =>
      readLiquidityTiers(
        (functionName, args) =>
          publicClient!.readContract({
            address: readChain.diamondAddress,
            abi: DIAMOND_ABI_VIEM,
            functionName,
            args: args as unknown[],
          }),
        address as Hex,
      ),
  });
}

// ── The optional rank ───────────────────────────────────────────────────

/** The sources the indexer route names, and the name each must be shown
 *  under (its attribution). */
export const RANK_SOURCES = { cg: 'CoinGecko', cp: 'CoinPaprika' } as const;
export type RankSource = keyof typeof RANK_SOURCES;

/** A stored list older than this is not shown: the pass refreshes daily. */
export const RANK_FRESH_SEC = 48 * 3600;

export interface RankLine {
  source: RankSource;
  rank: number;
  /** Unix seconds of the stored list the rank comes from. */
  listedAt: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isRank = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * The rank lines for `address` from the route's body: one per source whose
 * stored list is fresh and ranks the address. A body of the wrong shape, a
 * stale list or an address not on it yields nothing for that source.
 */
export function rankLines(body: unknown, address: string, nowSec: number): RankLine[] {
  if (!isObj(body) || !isObj(body.sources) || !Array.isArray(body.assets)) return [];
  const target = address.toLowerCase();
  const asset = body.assets.find((a) => isObj(a) && typeof a.address === 'string' && a.address.toLowerCase() === target);
  if (!isObj(asset) || !isObj(asset.ranks)) return [];
  const out: RankLine[] = [];
  for (const source of Object.keys(RANK_SOURCES) as RankSource[]) {
    const state = body.sources[source];
    const listedAt = isObj(state) ? state.listFetchedAt : null;
    if (typeof listedAt !== 'number' || !Number.isFinite(listedAt)) continue;
    if (nowSec - listedAt > RANK_FRESH_SEC || listedAt > nowSec + 3600) continue;
    const r = asset.ranks[source];
    if (!isObj(r) || !isRank(r.rank)) continue;
    out.push({ source, rank: r.rank, listedAt });
  }
  return out;
}

/** The rank lines of a pasted token. `chainId` is the TOKEN's chain, so a
 *  testnet (no stored lists) shows none. A failed read shows none too: the
 *  rank is an extra, and its absence says nothing about the token. */
export function useRankLines(address: string | undefined) {
  const { readChain } = useActiveChain();
  return useQuery({
    queryKey: ['assetRankings', readChain.chainId],
    enabled: needsSecurityCheck(readChain.chainId, address),
    staleTime: 60 * 60_000,
    retry: false,
    queryFn: () => getJson<unknown>(`/assets/rankings?chainId=${readChain.chainId}`),
    select: (body) => (address ? rankLines(body, address, Math.floor(Date.now() / 1000)) : []),
  });
}
