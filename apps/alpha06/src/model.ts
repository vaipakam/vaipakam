import {supportedDate, fillTerm} from './datedOrder.ts'
import { indexed } from './indexAgreement.ts'
import { tokens, networkId, type Network } from './chains.ts'
import { provisional } from './provisional.ts'
import { indexer } from './network.ts'
export const assets = tokens(networkId)
export type SymbolName = keyof typeof assets
export const names = Object.keys(assets) as SymbolName[]
export type Pair = {
  collectible?: { contract: `0x${string}`; token: bigint; rent: boolean; standard: 1 | 2 }
  id: string
  coin: SymbolName
  pledge: SymbolName
}
export const pairs = names.flatMap((coin) =>
  names.filter((x) => x !== coin).map((pledge) => ({ coin, pledge, id: coin + '-' + pledge })),
)
export const symbol = (address: string) => names.find((x) => assets[x].toLowerCase() === address?.toLowerCase())
export const units = (n: bigint) => Number(n) / 1e18
export const number = (n: number) => n.toLocaleString('en-US', { maximumSignificantDigits: 6 })
export const pct = (bps: number) => (bps / 100).toFixed(2) + '%'
export const short = (a: string) => a.slice(0, 6) + '…' + a.slice(-4)
export function parse(value: string, places = 18) {
  if (!/^\d{1,36}(\.\d+)?$/.test(value)) return 0n
  const [a, b = ''] = value.split('.')
  return b.length > places ? 0n : BigInt(a + b.padEnd(places, '0'))
}
export function exact(n: bigint) {
  return String(n / 10n ** 18n) + ('.' + String(n % 10n ** 18n).padStart(18, '0')).replace(/0+$/, '').replace(/\.$/, '')
}
export type Quote = {
  minimumFill?: bigint
  dueBy?: number
  network?: Network
  id: number
  pair: string
  lender: boolean
  owner: string
  filled: boolean
  open: bigint
  direct: bigint
  collateral: bigint
  rate: number
  days: number
  expiry: number
  pro: boolean
  partial: boolean
}
export type Loan = {
  loanId: number
  pair: string
  lender: string
  borrower: string
  lenderCurrentOwner: string
  borrowerCurrentOwner: string
  status: string
  initRateBps: number | null
  initDurationDays: number | null
  initPrincipal: string | null
  startTime: number
}
export type Feed = {
  raw?: { offers: AssetOrder[]; loans: (Entry & Loan & { principal: string })[] }
  preview?: ReturnType<typeof provisional>
  orders: Quote[]
  loans: Loan[]
  time: number
}
export type Entry = {
  collateralLegs?: unknown
  dueBy?: number | null
  durationDays?: number
  lendingAsset: string
  collateralAsset: string
  assetType: number
  collateralAssetType: number
  isSaleVehicle: boolean
  chainId: number
}
export function pairOf(o: Entry, id: Network = networkId) {
  if (o.chainId !== id || o.assetType !== 0 || o.collateralAssetType !== 0 || o.isSaleVehicle) return
  const addresses = tokens(id)
  return pairs.find(
    (p) =>
      addresses[p.coin].toLowerCase() === o.lendingAsset.toLowerCase() &&
      addresses[p.pledge].toLowerCase() === o.collateralAsset.toLowerCase(),
  )?.id
}
export type Listing = Entry & {
  offerId: number
  creator: string
  status: string
  offerType: number
  durationDays: number
  amount: string
  amountMax: string
  amountFilled: string
  collateralAmount: string
  interestRateBps: number
  interestRateBpsMax: number
  allowsPartialRepay: boolean
  useFullTermInterest: boolean
  expiresAt: number
  isOffsetVehicle: boolean
  takeoverLoanId: number | null
  refinanceTargetLoanId: number
  makerTerms?: { state: string }
}
export type AssetOrder = Listing & {
  tokenId: string
  quantity: string
  collateralTokenId: string
  collateralQuantity: string
  prepayAsset: string
}
export function quote(o: Listing, now: number, id: Network = networkId): Quote | undefined {
  const pair = pairOf(o, id)
  if (
    !pair ||
    o.collateralLegs != null || !supportedDate(o) ||
    o.status !== 'active' ||
    o.isOffsetVehicle ||
    o.refinanceTargetLoanId ||
    o.takeoverLoanId ||
    o.makerTerms?.state !== 'current' ||
    (o.expiresAt && o.expiresAt <= now) ||
    ![0, 1].includes(o.offerType)
  )
    return
  const days = o.dueBy ? fillTerm(o.dueBy, now).termDays : o.durationDays
  if (o.dueBy && !(days >= 1 && days <= 365)) return
  const open = BigInt(o.amountMax) - BigInt(o.amountFilled)
  if (open <= 0n) return
  const lender = o.offerType === 0
  return {
    pair,
    ...(id === networkId ? {} : { network: id }),
    id: o.offerId,
    owner: o.creator,
    lender,
    filled: BigInt(o.amountFilled) > 0n,
    open,
    minimumFill: /^\d+$/.test(o.amount) ? BigInt(o.amount) : undefined,
    direct: BigInt(lender ? o.amountMax : o.amount),
    collateral: BigInt(o.collateralAmount),
    rate: lender ? o.interestRateBps : o.interestRateBpsMax,
    days,
    ...(o.dueBy ? {dueBy:o.dueBy} : {}),
    expiry: o.expiresAt,
    pro: o.useFullTermInterest === false,
    partial: o.allowsPartialRepay,
  }
}
export const marketPath = (id: Network) => (id === 84532 ? '/api/market' : '/api/market?network=' + id)
export async function load(): Promise<Feed> {
  const [response, preview] = await Promise.all([
    indexed(networkId, marketPath(networkId), { signal: AbortSignal.timeout(30000) }),
    indexed(networkId, indexer + '/activity?chainId=' + networkId + '&limit=100&pending=1', {
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    })
      .then(async (r) => {
        if (!r.ok) return
        const page = await r.json()
        if (page.chainId === networkId) return provisional(page.pending, Date.now() / 1000)
      })
      .catch(() => undefined),
  ])
  if (!response.ok) throw Error()
  const book = await response.json()
  return snapshot(book, networkId, preview)
}
export function snapshot(
  book: { offers: AssetOrder[]; loans: (Entry & Loan & { principal: string })[]; time: number },
  id: Network,
  preview?: Feed['preview'],
): Feed {
  if (!Number.isFinite(book.time) || [...book.offers, ...book.loans].some((x) => x.chainId !== id))
    throw Error('Invalid market response')
  book = {...book, offers:book.offers.filter(o=>o.collateralLegs==null && supportedDate(o)),
    loans:book.loans.filter(l=>l.collateralLegs==null)}
  const orders: Quote[] = book.offers.flatMap((o: Listing) => quote(o, Date.now() / 1000, id) ?? [])
  const loans: Loan[] = book.loans.flatMap((l: Entry & Loan) => {
    const pair = pairOf(l, id)
    return pair ? [{ ...l, pair }] : []
  })
  const affected = new Set(preview?.items.map((row) => row.order))
  return {
    raw: { offers: book.offers, loans: book.loans },
    orders: orders.filter((o) => !affected.has(o.id)),
    loans,
    time: book.time,
    preview,
  }
}
// LibInitiationFee.rateFraction caps the unrounded fraction for the whole term.
export function feeRate(days: number, settings: bigint[]) {
  const [initial, period, annual, yearlyLimit] = settings
  const d = BigInt(days)
  const [num, den] = d <= period ? [initial * d, period] : [initial * 365n + annual * (d - period), 365n]
  return yearlyLimit !== undefined && num * 365n > yearlyLimit * d * den
    ? [yearlyLimit * d, 365n] : [num, den]
}
export function fees(amount: bigint, days: number, settings: bigint[]) {
  const [num, den] = feeRate(days, settings)
  return (amount * num) / (den * 10000n)
}
export function confirmed(
  l: Loan,
): l is Loan & { initPrincipal: string; initRateBps: number; initDurationDays: number } {
  return !!l.initPrincipal && l.initRateBps != null && !!l.initDurationDays
}
export function weighted(history: Loan[]) {
  const loans = history.filter(confirmed)
  const total = loans.reduce((a, l) => a + BigInt(l.initPrincipal), 0n)
  return total ? Number(loans.reduce((a, l) => a + BigInt(l.initPrincipal) * BigInt(l.initRateBps), 0n) / total) : null
}

// Never round spendable balances up. Transaction inputs always use exact().
export function compactBalance(amount: bigint) {
  const value = exact(amount)
  const [whole, fraction = ''] = value.split('.')
  if (fraction.length <= 6) return value
  if (amount < 1000000000000n) return '<0.000001'
  return '≈ ' + whole + ('.' + fraction.slice(0, 6)).replace(/0+$/, '').replace(/\.$/, '')
}

// A release pays as much as the current limits permit. Its queue row and
// destination must be revalidated separately at the simulation block.
export function matchesPreview(id: bigint | undefined, amount: bigint, reviewed: bigint, current: bigint) {
  if (id === undefined) return reviewed === current && (current === 0n || current === amount)
  return reviewed > 0n && current >= reviewed && current <= amount
}
