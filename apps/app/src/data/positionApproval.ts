/**
 * #3721 — whether a position token the connected wallet holds carries a
 * transfer approval, read live from the position token contract.
 *
 * The position token accepts a per-token approval only (an approval over all
 * of a holder's tokens is refused). The approved address can move the token
 * at once, and the position's payouts follow the token, so the loan page
 * states the approval and offers its removal. `getApproved` already answers
 * the approval in force: one given before the holder's latest lock, or any
 * while the holder is locked, reads as none, because the token does not
 * honour it.
 *
 * A read that fails is unknown, never "no approval".
 */
import { useQuery } from '@tanstack/react-query';
import type { PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';
import { useActiveChain } from '../chain/useActiveChain';
import { POSITION_NFT_ABI } from '../contracts/positionNft';

const ZERO = '0x0000000000000000000000000000000000000000';

/** The approval in force on one token: the approved address, or null for
 *  none. */
export type PositionApproval = `0x${string}` | null;

/** A raw `getApproved` answer as the approval in force. */
export function approvalOf(raw: string): PositionApproval {
  return raw.toLowerCase() === ZERO ? null : (raw as `0x${string}`);
}

/** Read the approval in force on `tokenId`. Throws when the read fails. */
export async function readPositionApproval(
  client: PublicClient,
  nft: `0x${string}`,
  tokenId: bigint,
): Promise<PositionApproval> {
  const raw = (await client.readContract({
    address: nft,
    abi: POSITION_NFT_ABI,
    functionName: 'getApproved',
    args: [tokenId],
  })) as string;
  return approvalOf(raw);
}

/** The read's state for one token: undefined while loading, 'unread' when it
 *  failed. */
export type PositionApprovalRead = PositionApproval | 'unread' | undefined;

export function positionApprovalQueryKey(chainId: number | undefined, tokenId: string) {
  return ['positionApproval', chainId, tokenId] as const;
}

/** The approval in force on one token the connected wallet holds. `enabled`
 *  false reads nothing. */
export function usePositionApproval(tokenId: string | undefined, enabled: boolean): PositionApprovalRead {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const nft = readChain.positionNft.nft;
  const on = enabled && tokenId !== undefined && !!nft && client !== undefined;
  const q = useQuery({
    queryKey: positionApprovalQueryKey(readChain.chainId, tokenId ?? ''),
    enabled: on,
    staleTime: 15_000,
    refetchInterval: 60_000,
    queryFn: () => readPositionApproval(client!, nft!, BigInt(tokenId!)),
  });
  if (!on) return undefined;
  if (q.isError) return 'unread';
  return q.data;
}
