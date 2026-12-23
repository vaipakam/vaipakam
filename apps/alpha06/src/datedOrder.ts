import { offerTermView } from '@vaipakam/lib/dueBy'
import type { Quote } from './model.ts'

export const utcStamp = (seconds: number) =>
  new Date(seconds * 1000).toISOString().slice(0,19).replace('T',' ') + ' UTC'

// Indexed times are seconds. Never infer fixed terms for a borrower with missing data.
export function supportedDate(o: {
  offerType: number; assetType: number; collateralAssetType: number; expiresAt: number; dueBy?: number | null
}) {
  if (o.dueBy === 0) return true
  if (o.dueBy == null) return o.offerType !== 1 && o.dueBy === undefined
  return o.offerType === 1 && o.assetType === 0 && o.collateralAssetType === 0 &&
    Number.isSafeInteger(o.dueBy) && o.dueBy <= 253402300799 &&
    Number.isSafeInteger(o.expiresAt) && o.expiresAt > 0 && o.expiresAt <= o.dueBy - 86400
}

export function fillTerm(dueBy: number, now: number) {
  return offerTermView({durationDays:0, dueBy},now)
}

export function currentOrders(rows: Quote[], now = Date.now()/1000): Quote[] {
  return rows.flatMap(row => {
    if (row.expiry && row.expiry <= now) return []
    if (!row.dueBy) return [row]
    const days = fillTerm(row.dueBy,now).termDays
    return days > 0 && days <= 365 ? [{...row,days}] : []
  })
}
