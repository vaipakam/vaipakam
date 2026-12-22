/**
 * EIP-7702 delegates that a wallet provider sets for its own smart account
 * feature, per network. A key wallet delegated to one of these is the
 * wallet's own account upgrade, not a third party's contract, so the wallet
 * notice states it calmly (`chain/delegation.ts`). It is still confirmed once
 * per wallet, network and delegate before the app signs, as the spec asks of
 * every delegation; any other delegate keeps the strong warning.
 *
 * Each entry names its source, and the address must be listed there for
 * that network. Add a delegate only from the provider's own published
 * deployments, and only for the networks it lists.
 *
 * - MetaMask's smart account (`EIP7702StatelessDeleGatorImpl`, delegation
 *   framework 1.3.0). Source: MetaMask's own deployments package,
 *   `@metamask/delegation-deployments` 2.1.0 (`DELEGATOR_CONTRACTS['1.3.0']`),
 *   which lists this address on every network below. The contract reports
 *   `NAME()` "EIP7702StatelessDeleGator" and `VERSION()` "1.3.0" (read on
 *   Base Sepolia, Base and Ethereum, 2026-12-16). It checks every call
 *   against the wallet's own key, so it acts only on what that wallet signs.
 */
import { getAddress } from 'viem';

type Hex = `0x${string}`;

export interface KnownDelegator {
  /** The wallet provider, as the notice names it. */
  provider: string;
  delegate: Hex;
  chainIds: readonly number[];
}

export const KNOWN_DELEGATORS: readonly KnownDelegator[] = [
  {
    provider: 'MetaMask',
    delegate: '0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B',
    // Ethereum, Optimism, BNB Chain, BNB Testnet, Polygon, Base, Arbitrum,
    // Base Sepolia, Arbitrum Sepolia: the networks this app serves or may
    // serve, each listed in the source above.
    chainIds: [1, 10, 56, 97, 137, 8453, 42161, 84532, 421614],
  },
];

/** The wallet provider whose own smart account `delegate` is on `chainId`,
 *  or null when it is not a known wallet delegate there. */
export function walletProviderDelegator(chainId: number, delegate: Hex): string | null {
  const d = getAddress(delegate);
  const hit = KNOWN_DELEGATORS.find((k) => getAddress(k.delegate) === d && k.chainIds.includes(chainId));
  return hit ? hit.provider : null;
}
