import { summarize } from './routing.ts'
import type { Holding } from './protocol.ts'
import { upcoming } from './planning.ts'

export function borrowings(loans: Holding[]) {
  const grouped = new Map<bigint, Holding[]>()
  for (const l of loans)
    if (l.borrower && l.status === 0 && l.borrowingId) {
      const rows = grouped.get(l.borrowingId) ?? []
      rows.push(l)
      grouped.set(l.borrowingId, rows)
    }
  return [...grouped]
    .map(([id, parts]) => {
      parts.sort((a, b) => Number((upcoming(a) || 2n ** 64n) - (upcoming(b) || 2n ** 64n)) || a.id - b.id)
      const { amount: principal, collateral, apr: rounded } = summarize(parts)
      const apr = principal ? rounded : undefined
      const payoff = parts.every((l) => l.payoff && l.payoff > 0n)
        ? parts.reduce((s, l) => s + l.payoff!, 0n)
        : undefined
      const summary = parts.find(l => l.reserveGroup === id)
      return { id, parts, principal, collateral, reserve: summary?.estimate, topUpsEnabled: summary?.topUpsEnabled, apr, payoff, next: upcoming(parts[0]) }
    })
    .sort((a, b) => Number(a.next - b.next))
}
export type Borrowing = ReturnType<typeof borrowings>[number]
export function sameMembers(parts: Pick<Holding, 'id'>[], counted: readonly bigint[]) {
  const ids = new Set(parts.map((p) => BigInt(p.id)))
  return (
    ids.size === parts.length &&
    ids.size === counted.length &&
    new Set(counted).size === ids.size &&
    counted.every((id) => ids.has(id))
  )
}
