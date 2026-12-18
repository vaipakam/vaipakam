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
export function matches(rows: Quote[], q: Search, now: number) {
  return rows
    .filter(
      (o) =>
        o.pair === q.pair &&
        o.lender !== q.lend &&
        !o.filled &&
        o.owner.toLowerCase() !== q.account?.toLowerCase() &&
        (!o.expiry || o.expiry > now) &&
        o.direct > 0n &&
        o.direct <= o.open &&
        o.collateral > 0n &&
        o.pro &&
        o.partial &&
        (q.lend ? o.days <= q.days : o.days >= q.days) &&
        (!q.amount || (q.lend ? o.direct <= q.amount : o.direct === q.amount)) &&
        (!q.apr || (q.lend ? o.rate >= q.apr : o.rate <= q.apr)) &&
        (!q.collateral || (q.lend ? o.collateral >= q.collateral : o.collateral <= q.collateral)),
    )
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
