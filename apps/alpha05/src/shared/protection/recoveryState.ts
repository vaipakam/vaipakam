/**
 * The account's recovery address as its vault holds it, read from the chain.
 * Kept to the contracts' own ABIs and viem, with no app module behind it, so
 * the passkey account's chain checks can use the same read (#4217).
 */
import type { Abi, PublicClient } from 'viem';
// The two ABI files themselves, not the `@vaipakam/contracts/abis` barrel:
// the barrel imports its JSON without an import attribute, which the e2e
// chain checks' native-ESM loader refuses. Same files, same entries.
import VaipakamVaultImplementationABI from '@vaipakam/contracts/abis/VaipakamVaultImplementation.json' with { type: 'json' };
import VaultFactoryFacetOwn from '@vaipakam/contracts/abis/VaultFactoryFacet.json' with { type: 'json' };
// A facet's file holds its functions; the shared errors and events are one
// file beside it (#4443), so a revert here still decodes by name.
import SharedErrorsAndEvents from '@vaipakam/contracts/abis/_shared.json' with { type: 'json' };

const VaultFactoryFacetABI = [...VaultFactoryFacetOwn, ...SharedErrorsAndEvents];

type Hex = `0x${string}`;

/** The account's recovery address as its vault holds it. */
export interface RecoveryState {
  /** The address in force now, or null. */
  inForce: Hex | null;
  /** A setting or change still waiting, or null. */
  pending: Hex | null;
  /** When the pending one comes into force (0 = none). */
  pendingAt: number;
  /** Whether the account was clawed back (its lock never lifts). */
  recovered: boolean;
}

const ZERO = /^0x0{40}$/i;

export async function readRecovery(c: Pick<PublicClient, 'readContract'>, vault: Hex, blockNumber?: bigint): Promise<RecoveryState> {
  const r = (await c.readContract({
    address: vault,
    abi: VaipakamVaultImplementationABI as Abi,
    functionName: 'protectionRecovery',
    ...(blockNumber === undefined ? {} : { blockNumber }),
  })) as readonly [Hex, Hex, bigint, boolean, bigint];
  return { inForce: ZERO.test(r[0]) ? null : r[0], pending: ZERO.test(r[1]) ? null : r[1], pendingAt: Number(r[2]), recovered: r[3] };
}

/** The account's vault on this Diamond (the zero address when it has none). */
export async function readVaultOf(c: Pick<PublicClient, 'readContract'>, diamond: Hex, account: Hex, blockNumber?: bigint): Promise<Hex> {
  return (await c.readContract({ address: diamond, abi: VaultFactoryFacetABI as Abi, functionName: 'getUserVaultAddress', args: [account], ...(blockNumber === undefined ? {} : { blockNumber }) })) as Hex;
}
