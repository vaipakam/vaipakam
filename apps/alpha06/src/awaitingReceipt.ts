import { networkId } from './chains.ts'
import type { Address, Hex } from 'viem'

// Keep hashes outside the connector’s component tree. A change of connector,
// a lost reader or a reload must not turn a submitted action into a fresh draft.
type Submission = { hash: Hex; outcome?: 'Succeeded' | 'Reverted'; block?: string }
const rows = new Map<string, readonly Submission[]>()
const listeners = new Set<() => void>()
const key = (account: Address) => 'alpha06.pending.' + networkId + '.' + account.toLowerCase()
const valid = (hash: unknown): hash is Hex => typeof hash === 'string' && /^0x[0-9a-f]{64}$/i.test(hash)

export function watchSubmissions(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function submissions(account: Address) {
  const id = key(account)
  if (!rows.has(id)) {
    let hashes: Hex[] = []
    try {
      const saved = JSON.parse(sessionStorage.getItem(id) ?? '[]')
      if (Array.isArray(saved)) hashes = saved.filter(valid)
    } catch {
      /* In-memory tracking still works. */
    }
    rows.set(
      id,
      [...new Set(hashes)].map((hash) => ({ hash })),
    )
  }
  return rows.get(id)!
}

function save(account: Address, entries: Submission[]) {
  const id = key(account)
  rows.set(id, entries)
  // Reloads re-verify receipts. Never infer a successful outcome from browser storage.
  const hashes = entries.map((entry) => entry.hash)
  try {
    if (hashes.length) sessionStorage.setItem(id, JSON.stringify(hashes))
    else sessionStorage.removeItem(id)
  } catch {
    /* Tab storage is optional. */
  }
  listeners.forEach((listener) => listener())
}

export function submitted(account: Address, hash: unknown) {
  if (!valid(hash)) return
  const current = submissions(account)
  if (!current.some((entry) => entry.hash === hash)) save(account, [...current, { hash }])
}

export function received(account: Address, hash: Hex, receipt: unknown) {
  const row = receipt as { transactionHash?: string; status?: string; blockNumber?: string } | null
  if (
    !valid(hash) ||
    !valid(row?.transactionHash) ||
    row.transactionHash.toLowerCase() !== hash.toLowerCase() ||
    !row.blockNumber ||
    !/^0x[0-9a-f]+$/i.test(row.blockNumber) ||
    !['0x0', '0x1'].includes(row.status ?? '')
  )
    return
  const current = submissions(account)
  const match = current.find((entry) => entry.hash === hash)
  if (!match || match.outcome) return
  const result: Submission = {
    hash,
    outcome: row.status === '0x1' ? 'Succeeded' : 'Reverted',
    block: BigInt(row.blockNumber).toString(),
  }
  save(
    account,
    current.map((entry) => (entry === match ? result : entry)),
  )
}

export function dismissReceipt(account: Address, hash: Hex) {
  save(
    account,
    submissions(account).filter((entry) => entry.hash !== hash),
  )
}
