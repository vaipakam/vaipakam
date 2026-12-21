import { networkId } from './chains.ts'
import type { Address, Hex } from 'viem'

// Keep hashes outside the connector’s component tree. A change of connector,
// a lost reader or a reload must not turn a submitted action into a fresh draft.
const rows = new Map<string, readonly Hex[]>()
const listeners = new Set<() => void>()
const key = (account: Address) => 'alpha06.pending.' + networkId + '.' + account.toLowerCase()
const valid = (hash: unknown): hash is Hex => typeof hash === 'string' && /^0x[0-9a-f]{64}$/i.test(hash)

export function watchSubmissions(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function awaitingReceipt(account: Address) {
  const id = key(account)
  if (!rows.has(id)) {
    let hashes: Hex[] = []
    try {
      const saved = JSON.parse(sessionStorage.getItem(id) ?? '[]')
      if (Array.isArray(saved)) hashes = saved.filter(valid)
    } catch { /* In-memory tracking still works. */ }
    rows.set(id, hashes)
  }
  return rows.get(id)!
}

function save(account: Address, hashes: Hex[]) {
  const id = key(account)
  rows.set(id, hashes)
  try {
    if (hashes.length) sessionStorage.setItem(id, JSON.stringify(hashes))
    else sessionStorage.removeItem(id)
  } catch { /* Tab storage is optional. */ }
  listeners.forEach(listener => listener())
}

export function submitted(account: Address, hash: unknown) {
  if (!valid(hash)) return
  const current = awaitingReceipt(account)
  if (!current.includes(hash)) save(account, [...current, hash])
}

export function received(account: Address, hash: Hex, receipt: unknown) {
  const row = receipt as { transactionHash?: string; status?: string; blockNumber?: string } | null
  if (!valid(hash) || row?.transactionHash?.toLowerCase() !== hash.toLowerCase() ||
      !row.blockNumber || !['0x0','0x1'].includes(row.status ?? '')) return
  const current = awaitingReceipt(account)
  const rest = current.filter(entry => entry.toLowerCase() !== hash.toLowerCase())
  if (current.length !== rest.length) save(account, rest)
}
