import { concat, encodeAbiParameters, keccak256, type Hex } from 'viem'
import { address } from './contacts.ts'

// OpenZeppelin StandardMerkleTree ["address"], as specified in the contract
// fixtures. Keep the reviewed order separate from the leaf sort order.
export function recipientSnapshot(maker: string, selected: readonly string[], named?: string) {
  const owner = address(maker)
  const first = named === undefined ? undefined : address(named)
  if (owner === first || selected.length > 256) throw Error('Invalid recipient selection')
  const wallets = selected.map(address)
  if (wallets.includes(owner) || new Set(wallets).size !== wallets.length) throw Error('Invalid recipient selection')
  const recipients = Object.freeze(wallets.filter(wallet => wallet !== first))
  if (!recipients.length) throw Error('Empty recipient list')
  const leaves = recipients.map(wallet => ({
    wallet,
    hash: keccak256(keccak256(encodeAbiParameters([{ type: 'address' }], [wallet]))),
  })).sort((a, b) => a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0)

  // Standard trees fill a complete binary tree from the final leaf backwards.
  const nodes = new Array<Hex>(2 * leaves.length - 1)
  leaves.forEach(({ hash }, i) => { nodes[nodes.length - 1 - i] = hash })
  for (let i = leaves.length - 2; i >= 0; i--) {
    const left = nodes[2 * i + 1], right = nodes[2 * i + 2]
    nodes[i] = keccak256(concat(left < right ? [left, right] : [right, left]))
  }
  // A missing recipient is distinct from a valid one-member empty proof.
  function proofFor(wallet: string) {
    const target = address(wallet)
    const index = leaves.findIndex(leaf => leaf.wallet === target)
    if (index < 0) return undefined
    const proof: Hex[] = []
    for (let i = nodes.length - 1 - index; i > 0; i = Math.floor((i - 1) / 2)) {
      proof.push(nodes[i % 2 ? i + 1 : i - 1])
    }
    return proof
  }
  // Never include wallet addresses or proofs in a serialized snapshot.
  return Object.freeze({ root: nodes[0], reviewedWallets: () => recipients, proofFor })
}
