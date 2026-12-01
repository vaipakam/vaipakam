/**
 * #3744 — who may change an offer follows its position token: the wallet
 * that holds it (or the manager of the account that holds it). The rule has
 * one runtime copy, the Diamond's `requireOfferHolder`, which reverts
 * `NotOfferHolder` for anyone else; this asks it rather than comparing the
 * offer's creator with the connected wallet, so a transferred offer's new
 * holder gets its controls and the creator who sold it does not.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { BaseError, ContractFunctionRevertedError } from 'viem';
import type { Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';

/** true when `account` may change offer `offerId`, false when the Diamond
 *  refuses it, null when the read could not be answered. */
export async function readMayChangeOffer(
  client: PublicClient,
  diamond: Address,
  offerId: bigint,
  account: Address,
): Promise<boolean | null> {
  try {
    await client.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'requireOfferHolder',
      args: [offerId, account],
    });
    return true;
  } catch (err) {
    const refused = err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError) !== null;
    return refused ? false : null;
  }
}

/** The connected wallet's right to change offer `offerId`: `undefined`
 *  while it is read, null when it could not be, else the Diamond's answer. */
export function useMayChangeOffer(offerId: string | number | bigint): boolean | null | undefined {
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: ['offerMayChange', readChain.chainId, String(offerId), address?.toLowerCase()],
    enabled: Boolean(publicClient) && Boolean(address),
    staleTime: 30_000,
    queryFn: () => readMayChangeOffer(publicClient!, readChain.diamondAddress as Address, BigInt(offerId), address as Address),
  });
  return address ? q.data : false;
}
