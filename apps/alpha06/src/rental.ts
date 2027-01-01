import type { AssetOrder } from './model.ts'

// Mirrors remainingRentalDays / accruedUnpaidRentalDays and the repayment pool.
// The deployment's repayment quote already includes the late charge.
export type Rental = {
  principal: bigint
  startTime: bigint
  durationDays: bigint
  lastDeductTime: bigint
  prepayAmount: bigint
  bufferAmount: bigint
  useFullTermInterest: boolean
}
export function returnQuote(r: Rental, at: bigint, late: bigint) {
  const day = 86400n
  if (!r.durationDays || !r.startTime || at < r.startTime || typeof r.useFullTermInterest !== 'boolean') return
  const elapsed = (at - r.startTime + day - 1n) / day || 1n
  const charged = r.useFullTermInterest || elapsed > r.durationDays ? r.durationDays : elapsed
  const paid = r.lastDeductTime > r.startTime ? (r.lastDeductTime - r.startTime) / day : 0n
  const rent = charged > paid ? (charged - paid) * r.principal : 0n
  const refund = r.prepayAmount + r.bufferAmount - rent - late
  if (rent > r.prepayAmount || refund < 0n) return
  return { rent, refund }
}

// An ERC-1155 price already covers the complete ordered quantity.
export function termRent(daily: bigint, days: string) {
  if (daily <= 0n || daily >= 2n ** 128n || !/^\d{1,3}$/.test(days) || +days < 1 || +days > 365) return
  return daily * BigInt(days)
}

// The id ERC-4907 publishes: its three functions, without supportsInterface.
// VaipakamVaultImplementation._supports4907 asks a collection for the same id.
export const rentalInterface = '0xad092b5c'

export function validNumber(id: string) {
  return typeof id === 'string' && /^\d{1,78}$/.test(id) && BigInt(id) < 2n ** 256n
}

// Used only after knownItem has established the deployment and standard.
export function fixedRental(o: AssetOrder) {
  return (
    Number.isSafeInteger(o.offerId) &&
    o.offerId > 0 &&
    /^0x[0-9a-f]{40}$/i.test(o.creator) &&
    validNumber(o.amount) &&
    o.amountMax === o.amount &&
    o.amountFilled === '0' &&
    !!termRent(BigInt(o.amount), String(o.durationDays)) &&
    validNumber(o.tokenId) &&
    validNumber(o.quantity) &&
    BigInt(o.quantity) > 0n &&
    (o.assetType === 2 || BigInt(o.quantity) === 1n) &&
    o.interestRateBps === 0 &&
    o.interestRateBpsMax === 0 &&
    o.dueBy === 0
  )
}

// A rental quotes the daily charge for all units, never the buffered prepayment.
export function rentalMatches(preview: import('./routing.ts').Acceptance | undefined, daily: bigint) {
  return daily > 0n && preview?.errorCode === 0 && preview.effectivePrincipal === daily &&
    preview.interestRateBps === 0n && preview.collateralAmount === 0n
}
