/**
 * #3744 — who may change an offer follows its position token: the wallet
 * that holds it (or the manager of the account that holds it). The rule has
 * one runtime copy, the Diamond's `requireOfferHolder`, which reverts
 * `NotOfferHolder` for anyone else; this asks it rather than comparing the
 * offer's creator with the connected wallet, so a transferred offer's new
 * holder gets its controls and the creator who sold it does not.
 *
 * Cancelling has its own authority, which this file reads separately
 * (`useMayCancelOffer`): the contract pays a cancel to the token holder,
 * except that a refinance request always belongs to its creator (its token,
 * once moved, carries nothing), so the creator of a moved request may still
 * cancel it while no longer passing `requireOfferHolder`.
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

/** true when `account` may cancel offer `offerId`, false when the cancel
 *  refuses it for authority (`NotCreatorOrNotExpired`), null when that
 *  could not be told. Asks the Diamond's own `cancelOffer` by simulation,
 *  so the rule (holder, refinance creator, expired or dead-route cleanup)
 *  has one runtime copy. The authority check runs before the cool-down, so
 *  a cool-down refusal still means the account may cancel; any other
 *  refusal (paused, accepted, sold) leaves the authority untold. */
export async function readMayCancelOffer(
  client: PublicClient,
  diamond: Address,
  offerId: bigint,
  account: Address,
): Promise<boolean | null> {
  try {
    await client.simulateContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'cancelOffer',
      args: [offerId],
      account,
    });
    return true;
  } catch (err) {
    const reverted = err instanceof BaseError ? err.walk((e) => e instanceof ContractFunctionRevertedError) : null;
    const name = reverted instanceof ContractFunctionRevertedError ? reverted.data?.errorName : undefined;
    if (name === 'NotCreatorOrNotExpired') return false;
    if (name === 'CancelCooldownActive') return true;
    return null;
  }
}

/** The connected wallet's right to cancel offer `offerId`: `undefined`
 *  while it is read, null when it could not be, else the Diamond's answer. */
export function useMayCancelOffer(offerId: string | number | bigint): boolean | null | undefined {
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: ['offerMayCancel', readChain.chainId, String(offerId), address?.toLowerCase()],
    enabled: Boolean(publicClient) && Boolean(address),
    staleTime: 30_000,
    queryFn: () => readMayCancelOffer(publicClient!, readChain.diamondAddress as Address, BigInt(offerId), address as Address),
  });
  return address ? q.data : false;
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
