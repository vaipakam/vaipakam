/**
 * #4339 — whether the connected wallet runs a delegated contract's code
 * (EIP-7702).
 *
 * A wallet that signed a 7702 authorization carries exactly
 * `0xef0100 ‖ <delegate address>` as its code on that network. From then on
 * the delegate's code runs for the wallet, so it can take any step the
 * wallet can, including every step on the wallet's vault. The app reads the
 * code before anything is signed and says so (DelegationBanner).
 *
 * A failed read is UNKNOWN, never "not delegated": the read throws instead of
 * answering, and a refresh that fails while the last answer was "none" turns
 * the status to unknown. A delegation already seen stays shown through a
 * failed refresh, since a failed read is no evidence that it was removed.
 *
 * Vaipakam keeps no register of delegates an owner chose, so every delegate is
 * shown as one Vaipakam does not know. The app never asks for a 7702
 * authorization (a test pins that no source file signs one).
 */
import { useQuery } from '@tanstack/react-query';
import { getAddress, type PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';
import { useActiveChain } from '../chain/useActiveChain';

/** The 7702 delegation designator: 3 bytes of prefix, then 20 address bytes. */
const DELEGATION_PREFIX = '0xef0100';
const DELEGATION_LENGTH = 2 + 2 * 23;

/** Re-read on the same cycle as the sanctions check: a delegation can be set
 *  or removed by the wallet at any time, outside the app. */
export const DELEGATION_REFRESH_MS = 30_000;

export type AccountCode =
  | { kind: 'none' }
  | { kind: 'delegated'; delegate: `0x${string}` }
  /** Code that is not a 7702 delegation: a contract account such as a Safe.
   *  It is the wallet itself, not a delegate, so no warning. */
  | { kind: 'contract' };

/** Classify the code an account carries. `undefined`, `0x` and `0x0` are no
 *  code (nodes differ in how they answer an empty account). */
export function classifyAccountCode(code: string | undefined): AccountCode {
  const raw = (code ?? '0x').toLowerCase();
  if (raw === '0x' || raw === '0x0') return { kind: 'none' };
  if (raw.startsWith(DELEGATION_PREFIX) && raw.length === DELEGATION_LENGTH) {
    return { kind: 'delegated', delegate: getAddress(`0x${raw.slice(DELEGATION_PREFIX.length)}`) };
  }
  return { kind: 'contract' };
}

/** One read of the wallet's code. Throws on a failed read. */
export async function readAccountCode(
  publicClient: PublicClient,
  wallet: `0x${string}`,
): Promise<AccountCode> {
  return classifyAccountCode(await publicClient.getCode({ address: wallet }));
}

export type DelegationStatus =
  | { status: 'none' }
  | { status: 'checking' }
  | { status: 'unknown' }
  | { status: 'delegated'; delegate: `0x${string}` };

/** What to show, from the query's last answer and whether its latest read
 *  failed. Exported for tests. */
export function delegationStatus(
  data: AccountCode | undefined,
  failed: boolean,
  settled: boolean,
): DelegationStatus {
  if (data?.kind === 'delegated') return { status: 'delegated', delegate: data.delegate };
  if (failed) return { status: 'unknown' };
  if (!settled || !data) return { status: 'checking' };
  return { status: 'none' };
}

/** What to show before the read is consulted: `none` only when no wallet is
 *  connected; `unknown` when one is but its network cannot be read here (a
 *  network the app does not serve can still be asked for a signature, so
 *  the unread state is said, never shown as no delegation). `undefined` means
 *  the read decides. Exported for tests. */
export function connectionStatus(hasWallet: boolean, readable: boolean): DelegationStatus | undefined {
  if (!hasWallet) return { status: 'none' };
  if (!readable) return { status: 'unknown' };
  return undefined;
}

/** The connected wallet's delegation on the network it is on. */
export function useWalletDelegation(): DelegationStatus {
  const { walletChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const enabled = Boolean(address && walletChain && publicClient);
  const { data, isError, isFetched } = useQuery({
    queryKey: ['walletDelegation', walletChain?.chainId, address?.toLowerCase()],
    enabled,
    staleTime: DELEGATION_REFRESH_MS,
    refetchInterval: DELEGATION_REFRESH_MS,
    retry: false,
    queryFn: () => readAccountCode(publicClient!, address!),
  });
  return connectionStatus(Boolean(address), Boolean(walletChain && publicClient)) ?? delegationStatus(data, isError, isFetched);
}
