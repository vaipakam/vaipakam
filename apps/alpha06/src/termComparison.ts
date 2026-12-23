import { offerTermView } from '@vaipakam/lib/dueBy'
import { networkId } from './chains.ts'
import type { Quote } from './model.ts'
import type { Offer } from './protocol.ts'

// Calendar comparison only. Never replace an offer's direct acceptance term.
export function comparisonTerm(date: string, now: number, bookDays: number) {
  const end = Date.parse(date + 'T23:59:59Z')
  if (!Number.isSafeInteger(end) || new Date(end).toISOString().slice(0, 10) !== date) return
  const view = offerTermView({ durationDays: 0, dueBy: BigInt(end / 1000) }, now)
  if (view.termDays === bookDays && view.termDays >= 1 && view.termDays <= 365) return view
}

export function postedLenders(rows: Quote[], pair: string, now: number, viewer?: string) {
  const seen = new Set<number>()
  return rows.filter((o) => {
    if (
      !o.lender ||
      o.pair !== pair ||
      (o.network ?? networkId) !== networkId ||
      o.owner.toLowerCase() === viewer?.toLowerCase() ||
      !Number.isSafeInteger(o.id) ||
      o.id < 1 ||
      !Number.isSafeInteger(o.days) ||
      o.days < 1 ||
      !Number.isSafeInteger(o.expiry) ||
      (o.expiry !== 0 && o.expiry <= now) ||
      o.open <= 0n ||
      seen.has(o.id)
    )
      return false
    seen.add(o.id)
    return true
  })
}

type Details = Pick<
  Offer,
  | 'id'
  | 'creator'
  | 'lendingAsset'
  | 'collateralAsset'
  | 'offerType'
  | 'accepted'
  | 'durationDays'
  | 'useFullTermInterest'
  | 'amountMax'
  | 'amountFilled'
  | 'expiresAt'
  | 'dueBy'
> & { lifecycleFlex: number }

// Undefined means a missing or superseded row. Never infer permission from duration.
export function shorterConsent(q: Quote, o: Details, loan: string, pledge: string, at: bigint) {
  if (
    o.id !== BigInt(q.id) ||
    o.creator.toLowerCase() !== q.owner.toLowerCase() ||
    o.lendingAsset.toLowerCase() !== loan.toLowerCase() ||
    o.collateralAsset.toLowerCase() !== pledge.toLowerCase() ||
    o.accepted ||
    o.offerType !== 0 ||
    o.dueBy !== 0n ||
    !o.useFullTermInterest ||
    o.durationDays !== BigInt(q.days) ||
    o.amountMax - o.amountFilled !== q.open ||
    o.expiresAt !== BigInt(q.expiry) ||
    (o.expiresAt !== 0n && o.expiresAt <= at) ||
    !Number.isInteger(o.lifecycleFlex) ||
    o.lifecycleFlex < 0 ||
    o.lifecycleFlex > 255
  )
    return
  return (o.lifecycleFlex & 4) !== 0 // LibVaipakam.LIFECYCLE_FLEX_SHORTER_TERM
}

export function forTerm(offers: Quote[], days: number, consent: ReadonlyMap<number, boolean>) {
  let exact = 0n,
    shorter = 0n,
    full = 0n,
    flexible = 0n,
    unknown = 0
  for (const o of offers) {
    if (days < 1 || o.days < days) continue
    if (o.pro) {
      if (o.days === days) exact += o.open
      else shorter += o.open
    } else if (o.days === days) full += o.open
    else if (consent.get(o.id)) flexible += o.open
    else if (!consent.has(o.id)) unknown++
  }
  return { exact, shorter, full, flexible, unknown }
}
