import { currentOrders } from './datedOrder.ts'
import type { Pair, Quote } from './model.ts'
import { matches } from './planning.ts'

// Indexed amounts in different assets cannot be compared as a platform TVL.
export function busyPairs(pairs: Pair[], orders: Quote[], now: number) {
  const groups = new Map<string, Quote[]>()
  for (const row of currentOrders(orders, now)) {
    if (row.open <= 0n) continue
    const group = groups.get(row.pair)
    if (group) group.push(row)
    else groups.set(row.pair, [row])
  }
  return pairs.map(pair => {
    const rows = groups.get(pair.id) ?? []
    return {pair, rows, count: rows.length}
  }).sort((a, b) => b.count - a.count)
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
