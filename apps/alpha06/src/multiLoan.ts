import { networkId } from "./chains.ts"
import type { Quote } from './model.ts'
import { matches } from './planning.ts'
import { summarize } from './routing.ts'

export const requestLimit = 48
export type Search = Parameters<typeof matches>[1]

// Compare whole requests only. A match is an illustration, never a batch instruction.
export function requestBundle(rows: Quote[], q: Search, now: number) {
  if (!q.lend || !q.account || q.amount <= 0n || !Number.isInteger(q.days) || q.days < 1 ||
      q.days > 365 || !Number.isInteger(q.apr) || q.apr <= 0 || q.apr > 10000) return
  const seen = new Set<number>()
  const book = matches(rows, q, now).filter(o => {
    if ((o.network ?? networkId) !== networkId || seen.has(o.id) || o.direct >= q.amount || !Number.isInteger(o.rate) || o.rate > 10000 ||
        !Number.isInteger(o.days) || o.days < 1) return false
    seen.add(o.id)
    return true
  }).slice(0, requestLimit)
  let best: Quote[] = []
  let score = 0n
  function consider(orders: Quote[]) {
    const weighted = orders.reduce((n,o) => n + o.direct * BigInt(o.rate), 0n)
    if (weighted > score || (weighted === score && orders.length < best.length)) {
      best = orders
      score = weighted
    }
  }
  // Earlier entries have the highest APR. Keep one per principal for the missing leg.
  const earlier = new Map<bigint, Quote>()
  for (const [i, o] of book.entries()) {
    const rest = q.amount - o.direct
    const first = earlier.get(rest)
    if (first) consider([first,o])
    for (let j = i + 1; j < book.length; j++) {
      const lead = earlier.get(rest - book[j].direct)
      if (lead) consider([lead,o,book[j]])
    }
    if (!earlier.has(o.direct)) earlier.set(o.direct,o)
  }
  if (best.length) return { orders: best, ...summarize(best.map(o => ({...o, principal:o.direct}))) }
}
