import type { Pair, Quote } from './model.ts'
import { matches } from './planning.ts'

// Indexed amounts in different assets cannot be compared as a platform TVL.
export function busyPairs(pairs: Pair[], orders: Quote[], now: number) {
  const counts = new Map<string, number>()
  for (const row of orders) {
    if (row.open <= 0n || (row.expiry && row.expiry <= now)) continue
    counts.set(row.pair, (counts.get(row.pair) ?? 0) + 1)
  }
  return pairs.map((pair) => ({ pair, count: counts.get(pair.id) ?? 0 })).sort((a, b) => b.count - a.count)
}

export function quickMatches(rows: Quote[], query: Parameters<typeof matches>[1], now: number) {
  if (
    !(
      query.amount > 0n &&
      query.apr > 0 &&
      query.apr <= 10000 &&
      query.days >= 1 &&
      query.days <= 365 &&
      (query.lend || query.collateral > 0n)
    )
  )
    return []
  return matches(rows, query, now).slice(0, 10)
}
