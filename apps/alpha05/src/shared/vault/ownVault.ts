/**
 * #4988 — the address of a wallet's own vault, worked out from the app's own
 * record of the network instead of asked of a node. An NFT is sent to that
 * address straight from the wallet, so a node's answer alone must not choose
 * where it goes.
 *
 * The app's record of a network carries the figure this needs from the
 * contracts' next deployment on. A main network without it is refused; a
 * test network without it goes by the chain's answer alone.
 */
import { getDeployment } from '@vaipakam/contracts/deployments';
import { predictVaultAddress } from '@vaipakam/lib/offerPostCommitment';
import { isMainnetChain } from '../../chain/endpoints';

type Hex = `0x${string}`;

export type VaultCheck =
  /** The answer is the wallet's own vault. */
  | 'own'
  /** The answer is another address. Nothing may be sent there. */
  | 'other'
  /** The app's record can't tell, and this network needs it to. */
  | 'unknown'
  /** The app's record can't tell; this is a test network. */
  | 'unchecked';

export interface VaultRecord {
  diamond: Hex;
  vaultProxyInitCodeHash?: Hex;
}

export function checkOwnVault(chainId: number, diamond: Hex, account: Hex, vault: Hex, record: VaultRecord | undefined = getDeployment(chainId)): VaultCheck {
  const hash = record?.diamond.toLowerCase() === diamond.toLowerCase() ? record.vaultProxyInitCodeHash : undefined;
  if (hash === undefined) return isMainnetChain(chainId) ? 'unknown' : 'unchecked';
  return predictVaultAddress(diamond, account, hash).toLowerCase() === vault.toLowerCase() ? 'own' : 'other';
}
