import { IndexUnavailable } from './readRecovery.ts'
import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }
import type { Network } from './chains.ts'
import { indexer } from './network.ts'

type Chain = { chainId: number; replay?: { replaying?: unknown } | null; deployment?: { diamond: string; resetPending: boolean } }
export function agrees(body: { chains?: Chain[] }, id: Network) {
  if (!Array.isArray(body?.chains)) return false
  const rows = body.chains.filter((c) => c?.chainId === id)
  const current = rows[0]?.deployment
  return (
    rows.length === 1 &&
    rows[0].replay?.replaying === false &&
    current?.resetPending === false &&
    current.diamond?.toLowerCase() === deployments[id].diamond.toLowerCase()
  )
}

// Only share a short-lived health read. Caller cancellation must not abort
// another page's check. Never keep the last success following a failure.
let pending: Promise<{ chains: Chain[] }> | undefined
let until = 0
export async function indexed(id: Network, input: string | URL, init?: RequestInit) {
  if (!pending || Date.now() >= until) {
    until = Date.now() + 5000
    pending = fetch(indexer + '/health/ingest', {
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    }).then((r) => {
      if (!r.ok) throw new IndexUnavailable(r.status)
      return r.json()
    })
  }
  if (!agrees(await pending, id)) throw Error('Index catching up with this deployment.')
  return fetch(input, init)
}
