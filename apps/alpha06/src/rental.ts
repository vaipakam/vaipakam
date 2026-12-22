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
