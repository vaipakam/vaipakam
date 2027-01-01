import { compareRoutes, type Preference } from './routing.ts'
import { assets, fees, type Pair, type Quote } from './model.ts'
import type { Address } from 'viem'
import { signedBound, type Stamp } from './openingStamp.ts'

export type Terms = { pair: Pair; amount: bigint; collateral: bigint; days: number; apr: number; preference?: Preference; orders?: Quote[]; stamp?: Stamp }
export type Source = { owner: Address; slot: number; offerId?: bigint }
export type Fill = { amount: bigint; collateral: bigint; rateBps: bigint; loanId: bigint; sourceIndex: bigint }
export type Preview = readonly [Fill[], unknown[], bigint, bigint, bigint]

export function instantArgs(t: Terms, s: Source | Source[], validUntil: bigint, ack = false) {
  if (
    t.amount <= 0n ||
    t.collateral <= 0n ||
    !Number.isInteger(t.days) ||
    t.days < 1 ||
    t.days > 365 ||
    !Number.isInteger(t.apr) ||
    t.apr < 0 ||
    t.apr > 10000
  )
    throw Error('Enter a date, principal, collateral and APR limit.')
  return [
    {
      lendingAsset: assets[t.pair.coin],
      collateralAsset: assets[t.pair.pledge],
      amountWanted: t.amount,
      collateralOffered: t.collateral,
      termDays: t.days,
      kind: 0,
      maxRateBps: BigInt(t.apr),
      allowsPartialRepay: true,
      minTotal: t.amount,
      validUntil,
      riskAndTermsConsent: true,
      rateFarFromAverageAcknowledged: ack,
      ...signedBound({ lend: false, pair: t.pair }, t.stamp),
      borrowingId: 0n,
    },
    (Array.isArray(s) ? s : [s]).map((x) => ({
      owner: x.owner,
      slot: x.slot,
      kind: x.offerId ? 1 : 0,
      offerId: x.offerId ?? 0n,
    })),
  ] as const
}

export function fullQuote(t: Terms, [fills, skips, received, vault, wallet]: Preview) {
  const f = fills[0]
  if (
    fills.length !== 1 ||
    skips.length ||
    received !== t.amount ||
    f.amount !== t.amount ||
    f.sourceIndex !== 0n ||
    f.collateral !== t.collateral ||
    vault + wallet !== t.collateral ||
    f.rateBps > BigInt(t.apr)
  )
    return
  return { vault, wallet, rate: Number(f.rateBps) }
}

export function instantBlock(enabled: boolean, eligible: boolean, open: boolean) {
  if (!eligible) return 'Instant borrowing requires two qualifying assets. Use posted offers or Set rate.'
  if (!enabled || !open) return 'Instant borrowing is paused or disabled.'
}

// LibRiskMath.minCollateralForLtvCap rounds up at each conversion.
export function requiredValue(debt: bigint, cap: number) {
  if (cap <= 0 || cap > 10000) throw Error('Invalid rule limit.')
  return (debt * 10000n + BigInt(cap) - 1n) / BigInt(cap)
}

export function instantPlan(t: Terms, sources: Source[], preview: Preview, settings: bigint[]) {
  const [fills, skips, received, vault, wallet] = preview
  if (
    !fills.length ||
    skips.length ||
    fills.length !== sources.length ||
    received !== t.amount ||
    vault + wallet !== t.collateral ||
    settings.length < 3
  )
    return
  const seen = new Set<string>()
  let principal = 0n,
    collateral = 0n,
    weighted = 0n,
    rate = 0,
    interest = 0n,
    fee = 0n
  for (const [i, f] of fills.entries()) {
    const s = sources[i]
    const key = s.offerId ? '#' + s.offerId : s.owner.toLowerCase() + ':' + s.slot
    if (
      seen.has(key) ||
      f.sourceIndex !== BigInt(i) ||
      f.amount <= 0n ||
      f.collateral <= 0n ||
      f.rateBps > BigInt(t.apr) ||
      (i && f.rateBps < fills[i - 1].rateBps)
    )
      return
    seen.add(key)
    principal += f.amount
    collateral += f.collateral
    weighted += f.amount * f.rateBps
    rate = Math.max(rate, Number(f.rateBps))
    interest += (f.amount * f.rateBps * BigInt(t.days)) / 3650000n
    fee += fees(f.amount, t.days, settings)
  }
  if (principal !== t.amount || collateral !== t.collateral) return
  return {
    sources,
    fills,
    vault,
    wallet,
    rate,
    fee,
    interest,
    cost: fee + interest,
    apr: Number((weighted + principal / 2n) / principal),
    auto: fills.reduce((n, f, i) => n + (sources[i].offerId ? 0n : f.amount), 0n),
  }
}

type Plan = NonNullable<ReturnType<typeof instantPlan>>
export function comparePlans(a: Plan, b: Plan, preference: Preference = 'cost') {
  const amount = a.fills.reduce((total, f) => total + f.amount, 0n)
  return compareRoutes(preference, amount, a.cost - b.cost, a.fills.length - b.fills.length) || Number(b.auto - a.auto)
}

// Match the lender requirement in LibOfferMatch. A legacy zero maximum
// applies the entire posted requirement, even for a smaller principal.
export function coversPostedCollateral(
  offer: { amountMax: bigint; collateralAmount: bigint },
  fill: Pick<Fill, 'amount' | 'collateral'>,
) {
  const required = offer.amountMax
    ? (offer.collateralAmount * fill.amount) / offer.amountMax
    : offer.collateralAmount
  return fill.collateral >= required
}

export function withinPostedRange(
  offer: { amount: bigint; amountMax: bigint; amountFilled: bigint; fillMode: number },
  amount: bigint,
) {
  if (amount <= 0n || amount < offer.amount || amount > offer.amountMax - offer.amountFilled) return false
  return offer.fillMode === 0 || (offer.fillMode === 1 && !offer.amountFilled && amount === offer.amount)
}

export function postedReady(refusal: number, setAt: bigint, age: bigint, now: bigint) {
  return refusal === 0 && (setAt === 0n || setAt + age <= now)
}

// Only read-only previews belong here. Preserve the first refusal if all fail.
export async function firstVerified<T, R>(routes: readonly T[], verify: (route: T) => Promise<R>): Promise<R> {
  let first: unknown
  for (const route of routes) {
    try {
      return await verify(route)
    } catch (error) {
      first ??= error
    }
  }
  throw first ?? Error('No available route.')
}

export function mixedParts(loans: readonly { loanId: bigint; borrowingId: bigint }[]) {
  const direct = loans.find((l) => !l.borrowingId)?.loanId
  const slot = loans.find((l) => l.borrowingId)
  if (
    loans.length !== 2 ||
    !direct ||
    !slot?.loanId ||
    direct === slot.loanId ||
    [direct, slot.loanId].some((id) => !Number.isSafeInteger(Number(id)))
  )
    return
  return { direct, auto: slot.loanId, group: slot.borrowingId }
}

export function missingCheckpoint(skips: unknown[]) {
  // IntentPairNoCheckpoint(address,address). Other refusals need their own remedy.
  return skips.some(x => x && typeof x === 'object' && 'reason' in x &&
    typeof x.reason === 'string' && x.reason.startsWith('0x2058db87'))
}

// A native call has one on-chain ceiling. A lower reviewed rate on
// any leg could otherwise rise to the highest rate before inclusion.
export function jointRate(fills: Fill[]) {
  return fills.length && fills.every(f => f.rateBps === fills[0].rateBps)
    ? Number(fills[0].rateBps) : undefined
}

// Individual previews are upper bounds only. A joint on-chain preview is
// mandatory because two slots can spend the same owner's lending balance.
export function sourceLists(rows: {source:Source; fill:Fill}[], amount: bigint, limit: number) {
  const lists: Source[][] = []
  const pool = rows.slice(0, 48)
  if (limit < 2) return lists
  for (let i = 0; i < pool.length; i++) {
    const first = pool[i]
    if (first.fill.amount >= amount) continue
    for (let j = i + 1; j < pool.length; j++) {
      const second = pool[j]
      if (first.fill.rateBps !== second.fill.rateBps) continue
      const left = amount - first.fill.amount - second.fill.amount
      if (left <= 0n) lists.push([first.source, second.source])
      // Leave room for another owner when earlier slots share a deposit.
      if (limit >= 3 && (left > 0n || first.source.owner.toLowerCase() === second.source.owner.toLowerCase())) {
        for (const last of pool.slice(j + 1)) {
          if (last.fill.rateBps === first.fill.rateBps && last.fill.amount >= left) lists.push([first.source, second.source, last.source])
          if (lists.length > 16) return lists
        }
      }
      if (lists.length > 16) return lists
    }
  }
  return lists
}

export function sameFills(actual: Fill[], expected: Fill[]) {
  return actual.length === expected.length && actual.every((f,i) =>
    f.sourceIndex === BigInt(i) && f.amount === expected[i].amount &&
    f.collateral === expected[i].collateral && f.rateBps === expected[i].rateBps)
}

export function sourceClass(sources: Source[]) {
  const orders = sources.filter(s => s.offerId).length
  return orders === 0 ? 'rules' : orders === sources.length ? 'orders' : 'both'
}

export async function verifiedChoices<T extends { sources: Source[] }, R>(
  ranked: T[], verify: (item:T) => Promise<R>,
) {
  const selected = new Set<string>()
  const results: R[] = []
  let first: unknown
  for (const item of ranked) {
    const key = sourceClass(item.sources) + item.sources.length
    if (selected.has(key)) continue
    try {
      results.push(await verify(item))
      selected.add(key)
    } catch (error) {
      first ??= error
    }
  }
  if (!results.length) throw first ?? Error('No available route.')
  return results
}

// The call binds the whole request. A source may be skipped, or an earlier
// one may cover the rest. Reproduce the contract's collateral rounding.
export function settledSplit(terms: Pick<Terms, 'amount' | 'collateral'>, reviewed: Fill[],
  loans: (Fill & {borrowingId: bigint})[],
  summary: {borrowingId: bigint; loansOpened: bigint; totalBorrowed: bigint; collateralLocked: bigint;
    skipped: readonly {sourceIndex: bigint}[]}) {
  const ceiling = jointRate(reviewed)
  if (ceiling === undefined || !summary.borrowingId || !loans.length ||
      summary.loansOpened !== BigInt(loans.length) || summary.totalBorrowed !== terms.amount ||
      summary.collateralLocked !== terms.collateral || new Set(loans.map(l=>l.loanId)).size !== loans.length) return false
  let remaining = terms.amount, pledge = terms.collateral, next = 0n, skipped = 0
  for (const loan of loans) {
    if (loan.sourceIndex >= BigInt(reviewed.length) || loan.sourceIndex < next) return false
    while (next < loan.sourceIndex) {
      if (summary.skipped[skipped++]?.sourceIndex !== next++) return false
    }
    next++
    if (!loan.loanId || loan.borrowingId !== summary.borrowingId || loan.amount <= 0n || loan.amount > remaining ||
        loan.rateBps > BigInt(ceiling) || loan.collateral <= 0n ||
        loan.collateral !== (loan.amount === remaining ? pledge : loan.amount * terms.collateral / terms.amount)) return false
    remaining -= loan.amount
    pledge -= loan.collateral
  }
  return !remaining && !pledge && skipped === summary.skipped.length
}
