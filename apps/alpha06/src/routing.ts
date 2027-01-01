import { tripleLimit } from './routeOptions.ts'
export { tripleLimit }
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

export type Preference = 'balanced' | 'cost' | 'fewest'

// Compare costs in the same units as principal. Balanced values one avoided
// position at one basis point of principal, not a prediction of gas prices.
export function compareRoutes(preference: Preference, principal: bigint, costDelta: bigint, partsDelta: number) {
  if (preference === 'fewest' && partsDelta) return partsDelta
  return Number(costDelta * 10000n + (preference === 'balanced' ? principal * BigInt(partsDelta) : 0n)) || partsDelta
}

export function allocate(rows: Quote[], query: Parameters<typeof matches>[1], now: number, settings: bigint[], preference: Preference = 'cost') {
  const target = query.amount
  if (query.lend || !query.account || target <= 0n || settings.length < 3) return
  const seen = new Set<number>()
  const eligible = matches(rows, { ...query, amount: 0n }, now).filter((o) => {
    if (seen.has(o.id) || o.direct > target) return false
    seen.add(o.id)
    return true
  })
  const priced = eligible.map((o) => {
    const fee = fees(o.direct, o.days, settings)
    const numerator = o.direct * BigInt(o.rate * o.days)
    return { o, fee, interest: numerator / 3650000n, score: numerator + fee * 3650000n }
  })
  type Leg = (typeof priced)[number]
  // Compare cost per unit without rounding away sub-token differences.
  const compare = (a: Leg, b: Leg) =>
    Number(a.score * b.o.direct - b.score * a.o.direct) || Number(a.o.collateral - b.o.collateral) || a.o.id - b.o.id
  priced.sort(compare)
  type Plan = { legs: Leg[]; cost: bigint; interest: bigint; fee: bigint; collateral: bigint; limited: boolean }
  const choices = new Map<number, Plan & { score: bigint }>()
  function consider(legs: Leg[]) {
    const collateral = legs.reduce((s, l) => s + l.o.collateral, 0n)
    if (query.collateral && collateral > query.collateral) return
    const fee = legs.reduce((s, l) => s + l.fee, 0n)
    const interest = legs.reduce((s, l) => s + l.interest, 0n)
    const cost = interest + fee
    const score = legs.reduce((s, l) => s + l.score, 0n)
    const prior = choices.get(legs.length)
    if (!prior || score < prior.score || (score === prior.score && collateral < prior.collateral)) {
      choices.set(legs.length, { legs, cost, interest, fee, score, collateral, limited: priced.length > tripleLimit })
    }
  }
  // Index earlier orders by amount. For each collateral ceiling retain
  // the cheapest affordable leg. Only earlier indices can complete a
  // combination, so the same order cannot be used twice.
  const byAmount = new Map<bigint, { ceiling: bigint; best: Leg }[]>()
  const shortlisted: typeof byAmount = new Map()
  function index(book: typeof byAmount, a: Leg) {
    const bucket = book.get(a.o.direct) ?? []
    const previous = bucket[bucket.length - 1]?.best
    if (!previous || compare(a, previous) < 0) {
      bucket.push({ ceiling: a.o.collateral, best: a })
      book.set(a.o.direct, bucket)
    }
  }
  function complement(book: typeof byAmount, amount: bigint, used: bigint) {
    const bucket = book.get(amount)
    if (!bucket) return
    if (!query.collateral) return bucket[bucket.length - 1].best
    let lo = 0,
      hi = bucket.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (bucket[mid].ceiling + used <= query.collateral) lo = mid + 1
      else hi = mid
    }
    return bucket[lo - 1]?.best
  }
  // Visit by increasing collateral so the prefix index needs only appends.
  // Limit only the quadratic search. All single and two-order matches remain eligible.
  // A route has at most three legs. For identical amount and collateral
  // a fourth offer cannot improve the price over the first three.
  const copies = new Map<string, number>()
  // Apply the bound after dropping redundant copies so that a crowded
  // price level cannot consume the shortlist with discarded entries.
  const triples = new Set<Leg>()
  for (const leg of priced) {
    const key = leg.o.direct + '-' + leg.o.collateral
    const count = copies.get(key) ?? 0
    if (count >= 3) continue
    copies.set(key, count + 1)
    triples.add(leg)
    if (triples.size === tripleLimit) break
  }
  const pool = [...priced].sort((a, b) => Number(a.o.collateral - b.o.collateral) || compare(a, b))
  const tail = pool.filter((l) => triples.has(l))
  let pos = 0
  for (const a of pool) {
    const left = target - a.o.direct
    if (!left) consider([a])
    else {
      const b = complement(byAmount, left, a.o.collateral)
      if (b) consider([a, b])
    }
    if (triples.has(a)) {
      pos++
      for (let j = pos; j < tail.length; j++) {
        const b = tail[j]
        if (left <= b.o.direct) continue
        const c = complement(shortlisted, left - b.o.direct, a.o.collateral + b.o.collateral)
        if (c) consider([a, b, c])
      }
    }
    index(byAmount, a)
    if (triples.has(a)) index(shortlisted, a)
  }
  const options = [...choices.values()].sort((a,b) =>
    compareRoutes(preference, target * 3650000n, a.score - b.score, a.legs.length - b.legs.length)
  ).map(plan => {
    const orders = plan.legs.sort(compare).map(l => l.o)
    return { ...plan, preference, orders, ...summarize(orders.map(o => ({ ...o, principal: o.direct }))) }
  })
  if (options.length) return { ...options[0], options }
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
// OfferAcceptFacet.AcceptError.TermsTooFresh. This only explains a refusal.
// A fresh preview must still succeed before any approval or signature.
// Solidity encodes AcceptError by position. wave10.test checks the entire order.
export const acceptanceCodes = [
  'None',
  'OfferAlreadyAccepted',
  'SanctionedAcceptor',
  'SanctionedCreator',
  'AssetPaused',
  'RiskAndTermsConsentRequired',
  'OfferExpired',
  'OfferPartiallyFilled',
  'SaleLoanNotActive',
  'SaleSelfBuy',
  'OfferIsCancelled',
  'SaleLoanPastMaturity',
  'SalePositionBelowSolvencyFloor',
  'SaleAdmissionBlocked',
  'SaleListingTermsStale',
  'ProtocolPaused',
  'SelfTrade',
  'RefinanceRequestUntakeable',
  'CadenceNotAdmitted',
  'PriceGuardRefused',
  'TermsTooFresh',
  'SignedOfferMalformed',
  'SignedOfferDeadlinePassed',
  'SignedOfferNonceUsed',
  'SignedOfferConsumed',
  'SignedOfferBadSignature',
  'SignedOfferUnsupportedShape',
  'SignedOfferMakerShort',
  'SignedOfferBelowMinimumValue',
  'SignedOfferBelowCancelFloor',
  'SignedOfferFeeAboveCap',
  'SignedOfferTakerNotAllowed',
  'SignedOfferCoSignatureInvalid',
  'CollectionParent',
  'TermsNotAccepted',
  'RateReferenceUnavailable',
  'RateReferenceUnusual',
  'RateRangeEmpty',
  'NetworkClosing',
  'SanctionedOfferHolder',
  'TakeoverOffer',
  'ExposureLimitReached',
  'PledgeRecordShort',
  'OpeningStampOutsideBound',
  'SignedOfferTakerNotListed',
  'SignedOfferTakerListAndTaker',
  'SignedOfferOpenTimeWithoutTaker',
  'SignedOfferListTimeWithoutBoth',
  'SignedOfferOpenTimeNotAfterListTime',
  'SignedOfferListNotYetOpen',
  'SignedOfferSettingsChanged',
  'SignedOfferPriceLimitMalformed',
  'LendingLimitReached',
  'AssetsNotAsAgreed',
  'SaleCannotComplete',
  'PayeeHasNoVault',
] as const
export const termsTooFresh = acceptanceCodes.indexOf('TermsTooFresh')
export function routeBlocker(remaining: Quote[], previews: Acceptance[], limits?: { balance: bigint; room: bigint }) {
  const reason = previews.map(x=>acceptanceReason(x?.errorCode)).find(Boolean)
  if (reason) return reason
  const waiting = remaining.find((_, i) => previews[i]?.errorCode === termsTooFresh)
  if (waiting) return 'Order #' + waiting.id + ' is in the waiting period for new or changed terms. Recheck after the wait.'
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

// Appended values of OfferAcceptFacet.AcceptError on Wave 10.
export function acceptanceReason(code:number) {
  return new Map<number,string>([
    [acceptanceCodes.indexOf('SignedOfferSettingsChanged'),'The maker changed vault settings. Request a new offer.'],
    [acceptanceCodes.indexOf('SignedOfferPriceLimitMalformed'),'The signed price limit is invalid. Request a new offer.'],
    [acceptanceCodes.indexOf('LendingLimitReached'),'The lending limit for this asset has been reached.'],
    [acceptanceCodes.indexOf('AssetsNotAsAgreed'),'Asset liquidity or price no longer matches the agreed terms.'],
    [acceptanceCodes.indexOf('SaleCannotComplete'),'The position sale cannot complete. Refresh the listing.'],
    [acceptanceCodes.indexOf('PayeeHasNoVault'),'The recipient needs a vault before this payment.'],
  ]).get(code)
}
