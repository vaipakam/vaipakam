import { networkId } from "./chains.ts"
import type { Quote } from './model.ts'
import { matches } from './planning.ts'
import { summarize } from './routing.ts'

export const requestLimit = 48
export type Search = Parameters<typeof matches>[1]

// Compare whole requests only. A match is an illustration, never a batch instruction.
export function requestBundle(rows: Quote[], q: Search, now: number) {
  // Markets allows "Any term" and no rate floor. Orders still need concrete terms.
  const validTerm = (days: number) => Number.isInteger(days) && days >= 1 && days <= 365
  if (!q.lend || !q.account || q.amount <= 0n || (q.days !== Infinity && !validTerm(q.days)) ||
      !Number.isInteger(q.apr) || q.apr < 0 || q.apr > 10000) return
  const seen = new Set<number>()
  const eligible = matches(rows, q, now).filter(o => {
    if ((o.network ?? networkId) !== networkId || seen.has(o.id) || !Number.isInteger(o.rate) ||
        o.rate < 0 || o.rate > 10000 || !validTerm(o.days)) return false
    seen.add(o.id)
    return true
  })
  const book = eligible.filter(o=>o.direct < q.amount).slice(0,requestLimit)
  const candidates = new Map<number,{orders:Quote[]; weighted:bigint}>()
  function consider(orders: Quote[]) {
    const weighted = orders.reduce((n,o) => n + o.direct * BigInt(o.rate), 0n)
    const prior = candidates.get(orders.length)
    if (!prior || weighted > prior.weighted) candidates.set(orders.length,{orders,weighted})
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
  if (!candidates.size) return
  const single = eligible.find(o=>o.direct === q.amount)
  if (single) consider([single])
  const options = [...candidates.values()]
    .sort((a,b)=>Number(b.weighted-a.weighted) || a.orders.length-b.orders.length)
    .map(({orders})=>({orders,...summarize(orders.map(o=>({...o,principal:o.direct})))}))
  return {...options[0], options}
}
