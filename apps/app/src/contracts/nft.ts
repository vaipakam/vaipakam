/**
 * Minimal NFT surface: who holds an NFT in a wallet, and whether its
 * collection knows renters. The app asks for no NFT approval: an NFT reaches
 * a vault only by its owner's own send (`nftSend.ts`).
 */
import { parseAbi } from 'viem';
import type { PublicClient } from 'viem';
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { useActiveChain } from '../chain/useActiveChain';
import { AssetType } from '../lib/types';
import { isAddressLike } from './erc20';

const NFT_ABI = parseAbi([
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function balanceOf(address account, uint256 id) view returns (uint256)',
  'function supportsInterface(bytes4 interfaceId) view returns (bool)',
]);

/** ERC-165 interface id for IERC4907 (rentable-NFT user rights). */
const IERC4907_INTERFACE_ID = '0xad092b5c' as const;

export type NftStandard = typeof AssetType.ERC721 | typeof AssetType.ERC1155;

/** Does this ERC-721 collection implement IERC4907 (on-chain renter
 *  rights)? The vault rents non-4907 NFTs too — it keeps its own renter
 *  registry and only FORWARDS setUser when the collection supports it
 *  (VaipakamVaultImplementation.setUser) — so `false` is a heads-up,
 *  not a blocker: apps outside Vaipakam won't see the renter.
 *  `undefined` while loading, `null` when the read failed. */
export function useNftRentalSupport(contract: string, standard: NftStandard) {
  const { walletChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const enabled =
    standard === AssetType.ERC721 && isAddressLike(contract) && Boolean(publicClient);

  return useQuery({
    queryKey: ['nftRentalSupport', walletChain?.chainId, contract.toLowerCase()],
    enabled,
    queryFn: async (): Promise<boolean | null> => {
      try {
        return await publicClient!.readContract({
          address: contract as `0x${string}`,
          abi: NFT_ABI,
          functionName: 'supportsInterface',
          args: [IERC4907_INTERFACE_ID],
        });
      } catch {
        // ERC-721 mandates ERC-165, so a revert usually means "no such
        // method" → effectively unsupported; transport failures land
        // here too, so report "couldn't check" rather than a hard no.
        return null;
      }
    },
  });
}

/** LIVE ownership re-read for submit paths — the checklist's cached
 *  query can be stale if the NFT was transferred/sold after review.
 *  Throws on transport failure (fail closed: nothing has been sent
 *  yet, so blocking on an unreadable chain is free). */
export async function readNftOwnershipLive(opts: {
  publicClient: PublicClient;
  contract: `0x${string}`;
  standard: NftStandard;
  tokenId: string;
  quantity: string;
  owner: `0x${string}`;
}): Promise<boolean> {
  const { publicClient, contract, standard, tokenId, quantity, owner } = opts;
  if (standard === AssetType.ERC721) {
    const current = await publicClient.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: 'ownerOf',
      args: [BigInt(tokenId)],
    });
    return current.toLowerCase() === owner.toLowerCase();
  }
  const balance = await publicClient.readContract({
    address: contract,
    abi: NFT_ABI,
    functionName: 'balanceOf',
    args: [owner, BigInt(tokenId)],
  });
  const needed = BigInt(quantity || '1');
  return balance >= (needed > 0n ? needed : 1n);
}
