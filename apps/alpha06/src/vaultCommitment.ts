import beacon from '@vaipakam/contracts/abis/VaultBeacon.json'
import factory from '@vaipakam/contracts/abis/VaultFactoryFacet.json'
import {
  PROOF_SIG,
  predictVaultAddress,
  randomCommitmentNonce,
  signatureProofTypedData,
  vaultProof,
  type CommitmentWindow,
  type VaultCommitment,
  type VaultProof,
} from '@vaipakam/lib/offerPostCommitment'
import {
  isAddressEqual,
  zeroAddress,
  type Abi,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem'

// The one place Alpha06 signs for a vault. Posting an order, adding to a
// lending balance and funding a reserve each carry the owner's signature over
// exactly what is set aside and under which terms. The owner's own vault
// checks it, accepts it once and only until its deadline. The shared builders
// decide what is signed. This module decides where and how.
type Wallet = {
  client: Pick<PublicClient, 'readContract'>
  wallet: WalletClient<Transport, Chain, Account>
  guard: () => Promise<void>
}

// A first-time owner has no vault yet. The protocol creates it at a known
// address during the same transaction, so sign for that address.
export async function vaultAddress(client: Wallet['client'], diamond: Address, owner: Address): Promise<Address> {
  const read = (functionName: string, args: unknown[] = []) =>
    client.readContract({ address: diamond, abi: factory as Abi, functionName, args }) as Promise<Address>
  const recorded = await read('getUserVaultAddress', [owner])
  if (!isAddressEqual(recorded, zeroAddress)) return recorded
  const source = await read('getVaultBeacon')
  if (isAddressEqual(source, zeroAddress)) throw Error('Vaults are not set up on this network yet.')
  const hash = (await client.readContract({
    address: source,
    abi: beacon as Abi,
    functionName: 'PROXY_INIT_CODE_HASH',
  })) as Hex
  return predictVaultAddress(diamond, owner, hash)
}

export async function signCommitment(
  { client, wallet, guard }: Wallet,
  diamond: Address,
  deadline: bigint,
  build: (window: CommitmentWindow) => VaultCommitment,
  ask: () => void,
): Promise<VaultProof> {
  const owner = wallet.account.address
  const vault = await vaultAddress(client, diamond, owner)
  const commitment = build({ nonce: randomCommitmentNonce(), deadline })
  await guard()
  ask()
  const typed = signatureProofTypedData(commitment, wallet.chain.id, vault)
  const signature = await wallet.signTypedData({
    ...(typed as unknown as Parameters<typeof wallet.signTypedData>[0]),
    account: wallet.account,
  })
  return vaultProof(commitment, PROOF_SIG, signature)
}
