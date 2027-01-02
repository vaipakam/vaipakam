import type { Quote } from './model.ts'
type Search = {
  lend: boolean
  pair: string
  amount: bigint
  collateral: bigint
  apr: number
  days: number
  account?: string
}
export function exclusion(o: Quote, q: Search, now: number) {
  if (o.pair !== q.pair || o.lender === q.lend) return 'Other side or market'
  if (o.filled || (o.expiry && o.expiry <= now) || o.direct <= 0n || o.direct > o.open || o.collateral <= 0n)
    return 'Unavailable for a full fill'
  if (o.owner.toLowerCase() === q.account?.toLowerCase()) return 'Your own order'
  if (!o.pro || !o.partial) return 'Different early repayment terms'
  if (q.lend ? o.days > q.days : o.days < q.days) return q.lend ? 'Due after your date' : 'Term too short'
  if (q.amount && (q.lend ? o.direct > q.amount : o.direct !== q.amount))
    return q.lend ? 'Above your lending limit' : 'Different loan amount'
  if (q.apr && (q.lend ? o.rate < q.apr : o.rate > q.apr))
    return q.lend ? 'Below your minimum APR' : 'Above your maximum APR'
  if (q.collateral && (q.lend ? o.collateral < q.collateral : o.collateral > q.collateral))
    return q.lend ? 'Too little collateral' : 'Requires more collateral'
}
export type Difference = Exclude<ReturnType<typeof exclusion>, undefined | 'Other side or market'>

// Count only the first mismatch for each counterparty order. Matching a single
// amount is distinct from contributing a leg to a combined route.
export function directSearch(rows: Quote[], q: Search, now: number) {
  const reasons = new Map<Difference, number>()
  const list = matches(rows, q, now, reason => reasons.set(reason, (reasons.get(reason) ?? 0) + 1))
  const skipped = [...reasons.values()].reduce((total, count) => total + count, 0)
  return {list, reasons, skipped, checked: list.length + skipped}
}

export function matches(rows: Quote[], q: Search, now: number, mismatch?: (reason: Difference) => void) {
  return rows
    .filter((o) => {
      const why = exclusion(o, q, now)
      if (why && why !== 'Other side or market') mismatch?.(why)
      return !why
    })
    .sort(
      (a, b) =>
        (q.lend ? b.rate - a.rate : a.rate - b.rate) ||
        Math.abs(q.days - a.days) - Math.abs(q.days - b.days) ||
        a.id - b.id,
    )
}
export function health(h?: bigint) {
  if (h === undefined) return 'Health unavailable'
  if (h < 10n ** 18n) return 'Liquidation risk'
  if (h < 12n * 10n ** 17n) return 'Low buffer'
  return 'Above alert level'
}
export function deadline(at: bigint, now: bigint) {
  if (!at) return 'Deadline unavailable'
  if (at <= now) return 'Due now or overdue'
  if (at - now <= 3n * 86400n) return 'Due within 3 days'
  return ''
}
export function openSlot(taken: number[]) {
  return Array.from({ length: 8 }, (_, i) => i).find((i) => !taken.includes(i))
}

export function openingLimit(cap: bigint, tier: number, thresholds: bigint[], tiered: boolean, minimumHealth: bigint) {
  const hf = tiered ? 10n ** 18n : minimumHealth
  if (!hf || !cap || (tiered && !tier)) return 0
  const healthCap = (thresholds[Math.max(0, tier - 1)] * 10n ** 18n) / hf
  return Number(cap < healthCap ? cap : healthCap)
}
export const outstanding = (status: number) => status === 0 || status === 4
export function upcoming({ due, checkpoint }: { due?: bigint; checkpoint?: bigint }) {
  return checkpoint && (!due || checkpoint < due) ? checkpoint : (due ?? 0n)
}
export function payoutReview(outcome: number, conditions: string) {
  const result = [
    'Wallet transfer',
    'Queued payout · Check the receipt for the release time.',
    'Held in your vault. No wallet payment yet.',
  ][outcome]
  if (!result || !conditions) throw Error('Check the payout route again.')
  return result + ' · ' + conditions
}

export function ownerRoute(protectedMode: boolean, locked: boolean, rows: number) {
  if (!protectedMode) return 'wallet'
  return locked || rows >= 16 ? 'vault' : 'queue'
}

export function stopNotice(name: string, short: boolean | undefined) {
  return short === undefined
    ? 'Exposure check unavailable for ' + name + '.'
    : short
      ? 'New loans adding ' + name + ' collateral are stopped until the pledged amount is corrected.'
      : ''
}

// A UTC calendar date expresses whole days from today. Direct trades retain
// the actual maker duration, starting when the transaction is mined.
export function utcDate(now: number, offset = 0) {
  return new Date(now + offset * 86400000).toISOString().slice(0, 10)
}
export function termDays(date: string, now: number) {
  if (!date) return 0
  const end = Date.parse(date + 'T00:00:00Z')
  const days = (end - Date.parse(utcDate(now) + 'T00:00:00Z')) / 86400000
  return days >= 1 && days <= 365 && utcDate(end) === date ? days : NaN
}

export function depth(rows: Quote[], pair: string, lend: boolean, days: number, now: number, account?: string) {
  const book = matches(
    rows,
    {
      pair,
      lend,
      account,
      amount: 0n,
      collateral: 0n,
      apr: 0,
      days: days === 0 ? (lend ? Infinity : 0) : days,
    },
    now,
  )
  const levels = new Map<number, { rate: number; total: bigint; orders: Quote[] }>()
  for (const order of book) {
    const level = levels.get(order.rate) ?? { rate: order.rate, total: 0n, orders: [] }
    level.total += order.direct
    level.orders.push(order)
    levels.set(order.rate, level)
  }
  return [...levels.values()]
}

export function settlementDates(now: number) {
  const today = utcDate(now)
  const end = utcDate(now, 365)
  const start = new Date(now)
  const dates: { date: string; label: string }[] = []
  for (let offset = 0; offset <= 12; offset++) {
    const month = start.getUTCMonth() + offset
    const year = start.getUTCFullYear()
    const mid = utcDate(Date.UTC(year, month, 15))
    const last = utcDate(Date.UTC(year, month + 1, 0))
    if (mid > today && mid <= end) dates.push({ date: mid, label: 'Mid-month' })
    if (last > today && last <= end) {
      const m = (month % 12) + 1
      dates.push({
        date: last,
        label: m === 12 ? 'Year-end' : m === 6 ? 'Half-year' : m % 3 === 0 ? 'Quarter-end' : 'Month-end',
      })
    }
  }
  const nextMid = dates.find((d) => d.label === 'Mid-month')
  const nextEnd = dates.find((d) => d.label !== 'Mid-month')
  const stops = dates.filter((d) => d === nextMid || d === nextEnd || !['Mid-month', 'Month-end'].includes(d.label))
  const sunday = utcDate(now, 7 - start.getUTCDay())
  if (!stops.some((s) => s.date === sunday)) stops.push({ date: sunday, label: 'Weekend' })
  return stops.sort((a, b) => a.date.localeCompare(b.date))
}

// Only an explicit continuous rule can send the zero cutoff to the contract.
export function lendingWindow(continuous: boolean, date: string, maximum: string, now: number) {
  const limit = continuous ? 365 : termDays(date, now)
  const days = maximum ? (/^[1-9]\d{0,2}$/.test(maximum) ? Number(maximum) : 0) : continuous ? 0 : limit
  if (!(days >= 1 && days <= limit)) return
  return { continuous, days, until: continuous ? 0n : BigInt(Date.parse(date + 'T23:59:59Z') / 1000) }
}

// Indicative direct liquidity. Each row is a distinct whole-day term.
export function alternatives(orders: Quote[], q: Search, now: number) {
  const byDay = new Map<number, { days: number; total: bigint; best: number }>()
  for (const o of matches(orders, { ...q, amount: 0n, days: 0 }, now)) {
    if (o.days < 1 || o.days > 365) continue
    const row = byDay.get(o.days) ?? { days: o.days, total: 0n, best: o.rate }
    row.total += o.direct
    byDay.set(o.days, row)
  }
  return [...byDay.values()]
    .sort((a, b) => Math.abs(a.days - q.days) - Math.abs(b.days - q.days) || a.best - b.best)
    .slice(0, 3)
}

export type Renewal = { account: string; pair: string; amount: bigint; id: number }

// Keep every boundary except size. matches orders equal-size ties by APR and term.
export function smallerLoan(rows: Quote[], q: Search, now: number) {
  if (q.lend || q.amount <= 0n) return
  return matches(rows, { ...q, amount: 0n }, now).reduce<Quote | undefined>(
    (best, o) => (o.direct < q.amount && (!best || o.direct > best.direct) ? o : best),
    undefined,
  )
}

// A fixed rule closes to new matches one day before its maturity limit.
// Count UTC days across every collateral pair sharing this lending asset.
export function ruleCapacity(
  rules: readonly { lendUntil: bigint }[],
  timestamp: bigint,
  limits: readonly [bigint, bigint] | undefined,
  proposed: bigint | undefined,
) {
  const day = 86400n
  const today = timestamp / day
  const days = new Set(rules.map((r) => r.lendUntil / day).filter((d) => d > today))
  const full = !!limits && BigInt(rules.length) >= limits[0]
  const newDay = !!proposed && !days.has(proposed / day)
  const datesFull = !!limits && BigInt(days.size) >= limits[1]
  const dates = [...days].filter((d) => d <= today + 365n).map((d) => utcDate(Number(d * day) * 1000)).sort()
  return { full, datesFull, blocked: full || (datesFull && newDay), dates }
}

// Raw checkpoints explain a wait. Only intentCalmStatus can clear the guard.
export function priceWait(hour: bigint, principal: string, collateral: string, records: readonly (bigint | undefined)[]) {
  const fallback = 'Waiting for usable price records for both assets from the previous two UTC hours.'
  if (records.length !== 6 || records.some((x) => x === undefined)) return fallback
  const at = (index: bigint) => new Date(Number(index) * 3600000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
  const missing = [2, 1].flatMap((offset) => {
    const names = [principal, collateral].filter((_, i) => records[i * 3 + offset] === 0n)
    return names.length ? [names.join(' and ') + ' at ' + at(hour - BigInt(offset))] : []
  })
  if (!missing.length) return 'Both hours have records, but the protocol cannot use them yet. Recheck later.'
  const next = records[1] && records[4] ? hour + 1n : hour + 2n
  const progress = records[0] && records[3]
    ? 'Both assets have records for the current hour.'
    : 'The current hour still needs price records.'
  return 'Missing ' + missing.join(', ') + '. ' + progress + ' Earliest possible recheck for a match · ' + at(next) + '. Other checks still apply.'
}

// Only a positive wallet contribution needs an exact allowance.
export function fundingApproval(allowance: bigint, debit: bigint) {
  if (debit === 0n || allowance === debit) return undefined
  return allowance === 0n ? debit : 0n
}
