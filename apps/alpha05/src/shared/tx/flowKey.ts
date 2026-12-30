/**
 * The key one action keeps its review, its form and its transaction under
 * when its subject is a number. A loan, offer or token number means one thing
 * only on one Diamond, and a review holds only for the wallet it was read
 * for, so the key names all of them. A transaction already sent stays under
 * the key it was sent with, and the shell lists it with its own network and
 * account whatever is connected now.
 */
import { useMemo } from 'react';
import { useAccount } from 'wagmi';
import { DEFAULT_CHAIN, getSupportedChain } from '../../chain/chains';

export interface FlowScope {
  chainId: number;
  diamond: `0x${string}`;
  /** The connected wallet; null when none is. */
  account: `0x${string}` | null;
}

export function flowKey(name: string, scope: FlowScope, subject: bigint | string): string {
  return `${name}.${subject.toString()}@${scope.chainId}:${scope.diamond.toLowerCase()}:${scope.account?.toLowerCase() ?? 'none'}`;
}

/** Where the page stands now: the screen's network and the connected wallet. */
export function useFlowScope(): FlowScope {
  const { address, chainId } = useAccount();
  const chain = getSupportedChain(chainId) ?? DEFAULT_CHAIN;
  return useMemo(() => ({ chainId: chain.chainId, diamond: chain.diamondAddress, account: address ?? null }), [chain, address]);
}
