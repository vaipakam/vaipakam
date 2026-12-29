import { currentOrders, dueWindow, fillTerm } from './datedOrder.ts'
import { networkId } from './chains.ts'
import type { Quote } from './model.ts'
import type { Offer } from './protocol.ts'

// Calendar comparison only. Never replace an offer's direct acceptance term.
export function comparisonTerm(date: string, now: number, bookDays: number) {
  const window = dueWindow(date)
  if (!window) return
  const view = fillTerm(window.dueBy, now)
  if (view.termDays === bookDays && view.termDays >= 1 && view.termDays <= 365) return view
}

export function postedSide(rows: Quote[], pair: string, now: number, lender: boolean, viewer?: string) {
  const seen = new Set<number>()
  return currentOrders(rows, now).filter((o) => {
    if (
      o.lender !== lender ||
      o.pair !== pair ||
      (o.network ?? networkId) !== networkId ||
      o.owner.toLowerCase() === viewer?.toLowerCase() ||
      !Number.isSafeInteger(o.id) ||
      o.id < 1 ||
      !Number.isSafeInteger(o.days) ||
      o.days < 1 ||
      o.days > 365 ||
      (o.minimumFill !== undefined && (o.minimumFill <= 0n || o.minimumFill > o.open)) ||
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

export function postedLenders(rows: Quote[], pair: string, now: number, viewer?: string) {
  return postedSide(rows, pair, now, true, viewer)
}

export type TermDraft = { amount: bigint; minimum: bigint; rate: number }
export type MarketIntent = {
  apr: number
  amount: bigint
  draft?: TermDraft
  mode: 'auto' | 'find' | 'post'
}

// Time-based interest only. Compare remaining principal, never a sum of routes.
// The counterparty can be a lender offering a longer term or a borrower
// requesting a shorter one. Both sides still require a protocol preview.
export function timeBased(rows: Quote[], days: number, draft?: TermDraft) {
  let exact = 0n,
    flexible = 0n,
    fits = 0,
    whole = 0,
    smaller = 0,
    largestSmaller = 0n,
    unchecked = 0
  const excluded = { termMismatch: 0, sizeMismatch: 0, rateMismatch: 0 }
  for (const o of rows) {
    if (days < 1 || !o.pro || (o.lender ? o.days < days : o.days > days)) {
      excluded.termMismatch++
      continue
    }
    if (o.days === days) exact += o.open
    else flexible += o.open
    if (!draft) continue
    const known = Number.isSafeInteger(o.rate) && o.rate >= 0 && o.rate <= 10000 &&
      o.minimumFill !== undefined && o.minimumFill > 0n && o.minimumFill <= o.open
    const rateFits = o.lender ? o.rate <= draft.rate : o.rate >= draft.rate
    if (o.open < draft.minimum) {
      // A subset of size mismatches, never an additional source of funding.
      if (known && rateFits) {
        smaller++
        if (o.open > largestSmaller) largestSmaller = o.open
      }
      excluded.sizeMismatch++
      continue
    }
    if (!known || o.minimumFill === undefined) {
      unchecked++
      continue
    }
    if (o.minimumFill > draft.amount) {
      excluded.sizeMismatch++
      continue
    }
    if (rateFits) {
      fits++
      if (o.open >= draft.amount) whole++
    } else excluded.rateMismatch++
  }
  return { exact, flexible, total: exact + flexible, fits, whole, smaller, largestSmaller, unchecked, excluded }
}

// Chronological examples only. Keep the selection and the nearest posted
// term on each side even when the chosen day has no exact order.
export function termChoices(rows: Quote[], days: number) {
  const terms = [...new Set(rows.filter((o) => o.pro).map((o) => o.days))].sort((a, b) => a - b)
  if (!days) return terms.slice(0, 3)
  // With a single posted term the user can still inspect either boundary.
  const earlier = terms.filter((d) => d < days).at(-1) ?? (days > 1 ? days - 1 : undefined)
  const later = terms.find((d) => d > days) ?? (days < 365 ? days + 1 : undefined)
  return [earlier, days, later].filter((d): d is number => d !== undefined)
}

// The inline ticket and the order book must use one clock and one selection.
export function termSnapshot(
  rows: Quote[],
  pair: string,
  now: number,
  viewer: string | undefined,
  lend: boolean,
  days: number,
  draft: TermDraft | undefined,
  fetched: number,
) {
  const offers = postedSide(rows, pair, now / 1000, !lend, viewer)
  const stamp =
    fetched > 0 && Number.isFinite(new Date(fetched).getTime())
      ? new Date(fetched).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
      : undefined
  return { offers, stamp, now, ...timeBased(offers, days, draft) }
}
export type TermSnapshot = ReturnType<typeof termSnapshot>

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
  const { exact, flexible: shorter } = timeBased(offers, days)
  let full = 0n,
    flexible = 0n,
    unknown = 0
  for (const o of offers) {
    if (days < 1 || o.days < days) continue
    if (o.pro) continue
    if (o.days === days) full += o.open
    else if (consent.get(o.id)) flexible += o.open
    else if (!consent.has(o.id)) unknown++
  }
  return { exact, shorter, full, flexible, unknown }
}
