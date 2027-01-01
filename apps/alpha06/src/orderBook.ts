import type { Quote } from './model.ts'
import type { Trade } from './protocol.ts'

export type Floor = { rateBps: number; atLeast: boolean; amount: string }
export type PickRate = { lend: boolean; rate: number; reset?: boolean }
export function suggestedFill(amount: bigint, floor: bigint, smaller = false) {
  const parts = smaller ? 8n : 4n
  const minimum = (amount + parts - 1n) / parts
  return floor > minimum ? floor : minimum
}
type RateLimit = Pick<Trade, 'rate' | 'lend' | 'limit'>
function rateBounds(t: RateLimit) {
  return {
    interestRateBps: t.limit && !t.lend ? 0n : BigInt(t.rate),
    interestRateBpsMax: t.limit && t.lend ? 10000n : BigInt(t.rate),
  }
}
export function postedRange(t: RateLimit) {
  const { interestRateBps: low, interestRateBpsMax: high } = rateBounds(t)
  const endpoint = (bps: bigint) => (Number(bps) / 100).toFixed(2) + '%'
  return (low === 0n ? '0%' : endpoint(low)) + '–' + (high === 10000n ? '100%' : endpoint(high))
}
// Keep legacy and refinancing orders exact unless the ticket explicitly opts in.
export function orderBounds(t: Trade) {
  const minimum = t.minimum ?? t.amount
  if (
    minimum <= 0n ||
    minimum > t.amount ||
    ((t.take || t.refinance !== undefined) && (t.minimum !== undefined || t.limit))
  )
    throw Error('Invalid order range')
  // A direct lender accepts the borrower floor. Scale its pledge to match,
  // rounding up by at most one token unit. The full budget stays pre-funded.
  const pledge = t.lend ? t.collateral : (t.collateral * minimum + t.amount - 1n) / t.amount
  return {
    collateralAmount: pledge,
    collateralAmountMax: t.collateral,
    amount: minimum,
    amountMax: t.amount,
    fillMode: minimum < t.amount ? 0 : 1,
    ...rateBounds(t),
  }
}
export function ladder(rows: Quote[], floors: Floor[], giving: boolean, step: number) {
  type Level = { low: number; high: number; direct: bigint; auto: bigint; orders: Quote[]; floors: Floor[] }
  const groups = new Map<number, Level>()
  function level(rate: number) {
    const key = Math.floor(rate / step)
    const group = groups.get(key) ?? { low: rate, high: rate, direct: 0n, auto: 0n, orders: [], floors: [] }
    group.low = Math.min(group.low, rate)
    group.high = Math.max(group.high, rate)
    groups.set(key, group)
    return group
  }
  for (const row of rows) {
    const g = level(row.rate)
    g.orders.push(row)
    g.direct += row.direct
  }
  if (!giving)
    for (const f of floors) {
      const g = level(f.rateBps)
      g.floors.push(f)
      g.auto += BigInt(f.amount)
    }
  let cumulative = 0n
  return [...groups.values()]
    .sort((a, b) => (giving ? b.low - a.low : a.low - b.low))
    .map((g) => {
      cumulative += g.direct
      return { ...g, cumulative }
    })
}

// Input levels start at the inside rate. Slice before reversing so the
// nearest offers stay next to the requests at every display limit.
export function displayLevels<T>(levels: T[], requests: boolean, count: number) {
  const visible = levels.slice(0, count)
  return requests ? visible : visible.reverse()
}

export function directGap(offers: Quote[], requests: Quote[]) {
  if (!offers.length || !requests.length) return undefined
  const ask = offers.reduce((rate, o) => Math.min(rate, o.rate), Infinity)
  const bid = requests.reduce((rate, o) => Math.max(rate, o.rate), -Infinity)
  return { ask, bid, difference: ask - bid }
}

// Fee and principal use the same loan-token units. Limit the estimated
// network cost to 10 bps per fill while preserving the eight-part floor.
export function feeMinimum(amount: bigint, floor: bigint, fee: bigint) {
  if (fee <= 0n || amount <= 0n) return
  const minimum = suggestedFill(amount, floor, true)
  const needed = fee * 1000n
  const proposed = needed > minimum ? needed : minimum
  return proposed < amount ? proposed : undefined
}
