import { createPublicClient, custom, parseAbi, verifyHash, type Address, type EIP1193Provider, type Hex } from 'viem'

export const unavailable = 'Cannot verify this signature on Base Sepolia right now. Check your wallet and retry.'

// Resolve contract owners on the selected network. A list never needs to
// leave the device. Only a digest and signature are used for ERC-1271.
export async function signedBy(owner: Address, hash: Hex, signature: Hex, provider?: EIP1193Provider) {
  if (typeof signature !== 'string' || !/^0x(?:[0-9a-f]{2}){0,8192}$/i.test(signature)) return false
  if (provider) {
    const client = createPublicClient({ transport: custom(provider, { retryCount: 0 }) })
    try {
      if ((await client.getChainId()) !== 84532) throw Error()
      const code = await client.getCode({ address: owner })
      if (code && code !== '0x') {
        const magic = await client.readContract({
          address: owner,
          abi: parseAbi(['function isValidSignature(bytes32,bytes) view returns (bytes4)']),
          functionName: 'isValidSignature',
          args: [hash, signature],
        })
        return magic.toLowerCase() === '0x1626ba7e'
      }
    } catch {
      throw Error(unavailable)
    }
  }
  return verifyHash({ address: owner, hash, signature }).catch(() => false)
}
