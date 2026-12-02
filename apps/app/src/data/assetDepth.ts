/**
 * #4147 — the per-asset lending depth on the active network: what lenders
 * could lend in one asset, and what is already lent, each from its own
 * source and stated apart.
 *
 *   - The chain's market ledger (`getMarketLedger`): money set aside in
 *     lending balances, what Auto-lend slots could lend now, what is lent on
 *     every route, and the parts of it lent from slots and through the
 *     instant market. Read from the chain now; Auto-lend is counted as of the
 *     start of today (UTC), as the contract states it.
 *   - The index (`GET /market/asset-depth`): the open on-book and signed
 *     lender offers, CHECKED by the shared parser
 *     (`@vaipakam/lib/assetDepthAnswer`) before anything renders.
 * The two are never added together: they are read at different times.
 */
import { useQuery } from '@tanstack/react-query';
import { useReadContract } from 'wagmi';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  AssetDepthAnswerError,
  parseAssetDepthAnswer,
  type AssetDepthAnswer,
} from '@vaipakam/lib/assetDepthAnswer';
import { useActiveChain } from '../chain/useActiveChain';
import { idleAware } from '../lib/idle';
import { getJson } from './indexer';

export type AssetDepthRead =
  | { kind: 'answer'; answer: AssetDepthAnswer }
  | { kind: 'unavailable' }
  | { kind: 'malformed'; part: string };

/** The pure half of the read, so the tests run bodies through it. */
export function checkAssetDepth(body: unknown, chainId: number, lendingAsset: string): AssetDepthRead {
  try {
    return { kind: 'answer', answer: parseAssetDepthAnswer(body, { chainId, lendingAsset }) };
  } catch (err) {
    if (err instanceof AssetDepthAnswerError) return { kind: 'malformed', part: err.part };
    throw err;
  }
}

export async function fetchAssetDepth(chainId: number, lendingAsset: string): Promise<AssetDepthRead> {
  const q = new URLSearchParams({ chainId: String(chainId), lendingAsset: lendingAsset.toLowerCase() });
  // Any refusal (including the index catching up, answered 503) is stated as unavailable.
  const body = await getJson<unknown>(`/market/asset-depth?${q.toString()}`);
  if (body === null) return { kind: 'unavailable' };
  return checkAssetDepth(body, chainId, lendingAsset);
}

export function useAssetDepthOffers(lendingAsset: string | null) {
  const { readChain } = useActiveChain();
  return useQuery({
    queryKey: ['assetDepth', readChain.chainId, lendingAsset?.toLowerCase() ?? null],
    queryFn: () => fetchAssetDepth(readChain.chainId, lendingAsset!),
    enabled: lendingAsset !== null,
    staleTime: 15_000,
    refetchInterval: idleAware(30_000),
  });
}

/** The market ledger for one lending asset, as the chain states it now. */
export interface MarketLedger {
  setAside: bigint;
  available: bigint;
  lent: bigint;
  lentFromSlots: bigint;
  lentInstant: bigint;
}

/** Shape the contract's five-figure answer, or null when it is not that. */
export function marketLedgerOf(data: unknown): MarketLedger | null {
  if (!Array.isArray(data) || data.length !== 5 || !data.every((v) => typeof v === 'bigint')) return null;
  const [setAside, available, lent, lentFromSlots, lentInstant] = data as bigint[];
  // The parts of what is lent can never exceed it; a reply that says so is not shown.
  if (lentFromSlots! > lent! || lentInstant! > lent!) return null;
  return { setAside: setAside!, available: available!, lent: lent!, lentFromSlots: lentFromSlots!, lentInstant: lentInstant! };
}

/**
 * The chain's market ledger for `lendingAsset`: the figures and the time they
 * were read, or null while unread or unreadable. A refresh that FAILS clears
 * the figures (the query keeps its last data on an error, which would show
 * old money as current), so the view says the chain could not be read.
 */
export function useMarketLedger(lendingAsset: string | null): {
  ledger: MarketLedger | null;
  readAt: number | null;
  pending: boolean;
} {
  const { readChain } = useActiveChain();
  const read = useReadContract({
    chainId: readChain.chainId,
    address: readChain.diamondAddress,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getMarketLedger',
    args: lendingAsset ? [lendingAsset as `0x${string}`] : undefined,
    query: { enabled: lendingAsset !== null, staleTime: 30_000, refetchInterval: idleAware(60_000) },
  });
  const ledger = read.isError ? null : marketLedgerOf(read.data);
  return {
    ledger,
    readAt: ledger && read.dataUpdatedAt > 0 ? Math.floor(read.dataUpdatedAt / 1000) : null,
    pending: read.isPending && lendingAsset !== null,
  };
}
