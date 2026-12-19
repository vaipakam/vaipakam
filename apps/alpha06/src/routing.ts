import { fees, type Quote, type Pair } from './model.ts'
import { matches } from './planning.ts'
import type { Trade } from './protocol.ts'

export function summarize(rows: { principal: bigint; rate: number; collateral: bigint }[]) {
  let amount = 0n,
    collateral = 0n,
    weighted = 0n
  for (const row of rows) {
    amount += row.principal
    collateral += row.collateral
    weighted += row.principal * BigInt(row.rate)
  }
  return { amount, collateral, apr: amount ? Number((weighted + amount / 2n) / amount) : 0 }
}

export function allocate(rows: Quote[], query: Parameters<typeof matches>[1], now: number, settings: bigint[]) {
  const target = query.amount
  if (query.lend || !query.account || target <= 0n || settings.length < 3) return
  const seen = new Set<number>()
  const eligible = matches(rows, { ...query, amount: 0n }, now).filter((o) => {
    if (seen.has(o.id) || o.direct > target) return false
    seen.add(o.id)
    return true
  })
  const priced = eligible.map((o) => ({
    o,
    fee: fees(o.direct, o.days, settings),
    interest: (o.direct * BigInt(o.rate * o.days)) / 3650000n,
  }))
  type Leg = (typeof priced)[number]
  type Plan = { legs: Leg[]; cost: bigint; interest: bigint; fee: bigint; collateral: bigint; limited: boolean }
  let best: Plan | undefined, rank: bigint | undefined
  function consider(legs: Leg[]) {
    const collateral = legs.reduce((s, l) => s + l.o.collateral, 0n)
    if (query.collateral && collateral > query.collateral) return
    const fee = legs.reduce((s, l) => s + l.fee, 0n)
    const interest = legs.reduce((s, l) => s + l.interest, 0n)
    const cost = interest + fee
    const score = legs.reduce((s, l) => s + l.o.direct * BigInt(l.o.days * l.o.rate), fee * 3650000n)
    if (
      !best ||
      rank === undefined ||
      score < rank ||
      (score === rank &&
        (legs.length < best.legs.length || (legs.length === best.legs.length && collateral < best.collateral)))
    ) {
      rank = score
      best = { legs, cost, interest, fee, collateral, limited: priced.length > 80 }
    }
  }
  // Consider every exact single. Bound combination work even on large books.
  for (const leg of priced) if (leg.o.direct === target) consider([leg])
  const pool = priced.slice(0, 80)
  for (let i = 0; i < pool.length; i++) {
    const a = pool[i]
    for (let j = i + 1; j < pool.length; j++) {
      const b = pool[j],
        left = target - a.o.direct - b.o.direct
      if (!left) consider([a, b])
      if (left > 0n) for (let k = j + 1; k < pool.length; k++) if (pool[k].o.direct === left) consider([a, b, pool[k]])
    }
  }
  if (!best) return
  const plan = best as Plan
  const orders = plan.legs.map((l) => l.o)
  return { ...plan, orders, ...summarize(orders.map((o) => ({ ...o, principal: o.direct }))) }
}
export function routeStep(pair: Pair, orders: Quote[], index: number): Trade {
  const take = orders[index]
  return {
    pair,
    take,
    lend: false,
    amount: take.direct,
    rate: take.rate,
    collateral: take.collateral,
    days: take.days,
    route: { orders, index },
  }
}

export type Acceptance = {
  errorCode: number
  effectivePrincipal: bigint
  collateralAmount: bigint
  interestRateBps: bigint
}
export function routeBlocker(remaining: Quote[], previews: Acceptance[], limits?: { balance: bigint; room: bigint }) {
  if (
    remaining.some((o, i) => {
      const preview = previews[i]
      return (
        !preview ||
        preview.errorCode !== 0 ||
        preview.effectivePrincipal !== o.direct ||
        preview.collateralAmount !== o.collateral ||
        preview.interestRateBps !== BigInt(o.rate)
      )
    })
  )
    return 'The protocol cannot fill every selected order on these terms. Refresh or select a different order.'
  if (limits) {
    const required = remaining.reduce((sum, o) => sum + o.collateral, 0n)
    if (limits.balance < required) return 'Your wallet needs enough collateral for all remaining loans.'
    if (limits.room < required) return 'The remaining loans exceed shared collateral capacity. Choose a smaller amount.'
  }
}

export function permittedOpening(
  offer: Quote,
  risk: { ltv: bigint; capacity: bigint; floor: bigint; amountCap: bigint; access: number },
) {
  return (
    risk.access === 0 && risk.ltv <= risk.capacity && offer.collateral >= risk.floor && offer.direct <= risk.amountCap
  )
}

// Mirror CollateralConcentrationFacet._high using the contract's valuation
// of the entire projected pledge. Rounding each increment can miss a crossing.
export type Concentration = {
  level: number
  ratioX100: bigint
  pledged: bigint
  depthRef: bigint
  highX100: number
  tier: number
  regimeCapBps: bigint
  loweredCapBps: bigint
}
export function projectedCap(current: bigint, c: Concentration, value: bigint) {
  if (
    c.tier !== 0 &&
    c.loweredCapBps < c.regimeCapBps &&
    value * 100n >= c.depthRef * BigInt(c.highX100) &&
    c.loweredCapBps < current
  )
    return c.loweredCapBps
  return current
}
