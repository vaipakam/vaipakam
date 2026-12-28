import { createPublicClient, http, type Address } from 'viem'
import { proxyFor } from './readRecovery.ts'

export type Counts = readonly [number, number]

export function queueState(wallet: Counts, network?: Counts) {
  if (!network) return 'unknown'
  const [latest, pending] = wallet
  const [confirmed, queued] = network
  if (![...wallet, ...network].every(n => Number.isSafeInteger(n) && n >= 0)) return 'unknown'
  if (latest !== confirmed || queued < confirmed || pending < latest) return 'disagree'
  if (queued > confirmed) return 'pending'
  // A node may not see a private wallet queue. Never infer that it is empty.
  return pending === latest + 1 ? 'walletOnly' : 'disagree'
}

export async function networkCounts(id: number, address: Address): Promise<Counts | undefined> {
  const url = proxyFor(id)
  if (!url || typeof window === 'undefined') return
  const client = createPublicClient({
    transport: http(url, { timeout: 4500, retryCount: 0, fetchOptions: {
      credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    } }),
  })
  try {
    if (await client.getChainId() !== id) return
    return await Promise.all([
      client.getTransactionCount({ address, blockTag: 'latest' }),
      client.getTransactionCount({ address, blockTag: 'pending' }),
    ])
  } catch {
    return
  }
}
