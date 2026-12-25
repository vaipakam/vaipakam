import {networkId} from './chains.ts'
import type { Offer } from './protocol.ts'
import { quote, type Feed, type Loan, type Quote } from './model.ts'

export type Change = { kind: 'order' | 'loan'; id: bigint; opening?: { block: bigint; principal: bigint } }
export type Snapshot = { opened?: Loan[]; orders: Map<number, Quote | undefined>; statuses: Map<number, string>; block: bigint }

export function changedRows(rows: { at: number; change?: Change; changes?: Change[] }[], now: number) {
  const unique = new Map<string, Change>()
  for (const { at, change: single, changes } of rows) {
    for (const change of [...(single ? [single] : []), ...(changes ?? [])])
      if (change && now - at < 600000 && change.id > 0n && change.id <= BigInt(Number.MAX_SAFE_INTEGER))
        if (!unique.has(change.kind + change.id) || (change.opening && !unique.get(change.kind + change.id)?.opening)) unique.set(change.kind + change.id, change)
  }
  return [...unique.values()]
}

// Only plain Alpha06 orders are eligible. Special vehicles and stale
// maker consents must not be revived while waiting for the shared index.
export function checkedQuote(id: bigint, o: Offer, current: boolean, linked: bigint, time: bigint) {
  if (
    o.id !== id ||
    o.dueBy == null ||
    !current ||
    linked ||
    o.accepted ||
    o.linkKind ||
    o.refinanceTargetLoanId ||
    o.refinanceCarryOver ||
    o.periodicInterestCadence ||
    o.allowsParallelSale ||
    o.allowsPrepayListing
  )
    return
  return quote(
    {
      ...o,
      dueBy: Number(o.dueBy),
      chainId: networkId,
      status: 'active',
      offerId: Number(id),
      isSaleVehicle: false,
      isOffsetVehicle: false,
      takeoverLoanId: null,
      refinanceTargetLoanId: 0,
      makerTerms: { state: 'current' },
      durationDays: Number(o.durationDays),
      amount: String(o.amount),
      amountMax: String(o.amountMax),
      amountFilled: String(o.amountFilled),
      collateralAmount: String(o.collateralAmount),
      interestRateBps: Number(o.interestRateBps),
      interestRateBpsMax: Number(o.interestRateBpsMax),
      expiresAt: Number(o.expiresAt),
    },
    Number(time),
  )
}
export function mergeMarket(feed: Feed, changes: Change[], snapshot?: Snapshot, failed = false): Feed {
  const touched = new Set(changes.filter((x) => x.kind === 'order').map((x) => Number(x.id)))
  const orders = feed.orders.filter((o) => !touched.has(o.id))
  for (const [id, o] of snapshot?.orders ?? []) if (o && touched.has(id)) orders.unshift(o)
  const loans = new Map(feed.loans.map(l => [l.loanId, l]))
  for (const row of snapshot?.opened ?? []) {
    if (!loans.has(row.loanId)) loans.set(row.loanId, row)
  }
  return {
    ...feed,
    orders,
    loans: [...loans.values()].sort((a, b) => b.loanId - a.loanId).map((l) => {
      const status = changes.some((x) => x.kind === 'loan' && Number(x.id) === l.loanId)
        // The index may still say active after a verified payoff. Never
        // present that older status as current during a fresh wallet check.
        ? snapshot?.statuses.get(l.loanId) ?? (failed || snapshot ? 'Unverified' : 'Updating…')
        : undefined
      return status ? { ...l, status } : l
    }),
  }
}
