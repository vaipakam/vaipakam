import { predictVaultAddress } from '@vaipakam/lib/offerPostCommitment'
import { isAddressEqual, isHex, type Address } from 'viem'

export function verifyVault(
  chain: number, diamond: Address, owner: Address, destination: Address,
  record: { diamond: string; vaultProxyInitCodeHash?: string },
) {
  const hash = record.vaultProxyInitCodeHash
  if (record.diamond.toLowerCase() !== diamond.toLowerCase()) throw Error('Deployment changed.')
  if (hash === undefined && [84532, 421614, 97, 31337].includes(chain)) return
  if (!isHex(hash) || hash.length !== 66 || !isAddressEqual(predictVaultAddress(diamond, owner, hash), destination))
    throw Error('Cannot verify the NFT destination. Do not send.')
}

// VLT-321 requires all protected units to arrive in the order-bound transfer.
export function walletUnits(quantity: bigint, available: bigint, protectedVault: boolean) {
  if (quantity <= 0n || available < 0n) throw Error('Check the NFT quantity.')
  return protectedVault ? quantity : quantity > available ? quantity - available : 0n
}
