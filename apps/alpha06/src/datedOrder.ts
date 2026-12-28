import { offerTermView } from '@vaipakam/lib/dueBy'
import type { Abi } from 'viem'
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

export function dueWindow(date: string, early?: number) {
  const end = Date.parse(date + 'T23:59:59Z') / 1000
  if (!Number.isSafeInteger(end) || end <= 86400 || utcStamp(end).slice(0,10) !== date) return
  const expiry = early ?? end - 86400
  if (!Number.isSafeInteger(expiry) || expiry <= 0 || expiry > end - 86400) return
  return { dueBy:end, expiry }
}

export function checkWindow(dueBy:number, expiry:number, days:number, now:bigint, age=0n) {
  if (!supportedDate({offerType:1,assetType:0,collateralAssetType:0,expiresAt:expiry,dueBy}) ||
    !dueBy || BigInt(expiry) <= now + age || days < 1 || days > 365 ||
    fillTerm(dueBy,Number(now)).termDays !== days)
    throw Error('The funding window or term changed. Close this review and check the date again.')
}

// viem returns multiple outputs as an array. Resolve the limit using the
// same exported ABI that decoded the response, even if more fields follow.
export function maxOfferDurationDays(abi: Abi, values: unknown) {
  const bundle = abi.find(item => item.type === 'function' && item.name === 'getProtocolConfigBundle')
  if (bundle?.type !== 'function' || !Array.isArray(values) || values.length !== bundle.outputs.length) return
  const index = bundle.outputs.findIndex(output => output.name === 'maxOfferDurationDays')
  if (index < 0 || bundle.outputs[index].type !== 'uint256') return
  const limit: unknown = values[index]
  return typeof limit === 'bigint' && limit >= 0n ? limit : undefined
}
