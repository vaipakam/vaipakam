import { isAddress, zeroAddress } from 'viem'
export function phase(at: bigint, due: bigint, end: bigint, opens?: bigint) {
  if (due <= 0n || end < due) throw Error('Deadline unavailable.')
  if (at > end) return 'Grace ended'
  if (at > due) return 'In grace'
  if (at === due) return 'Due now'
  return opens && at >= opens ? 'Near maturity' : 'In term'
}
export function listingWindow(hours: string, now: bigint, due: bigint) {
  if (!/^\d{1,3}$/.test(hours)) throw Error('Enter whole hours.')
  const seconds = BigInt(hours) * 3600n
  if (seconds < 3600n || seconds > 2592000n || due < now + 3600n)
    throw Error('Listing needs 1–720 hours and at least one hour remaining.')
  return { seconds, expiry: now + seconds < due ? now + seconds : due }
}
export function buyer(kind: number, ref: string, slot: string) {
  if (kind === 1 && /^[1-9]\d{0,75}$/.test(ref)) return { kind, offerId: BigInt(ref), slot: 0, slotOwner: zeroAddress }
  if (
    (kind === 0 || kind === 2) &&
    isAddress(ref) &&
    ref.toLowerCase() !== zeroAddress &&
    /^\d{1,3}$/.test(slot) &&
    Number(slot) <= 255
  )
    return { kind, offerId: 0n, slot: Number(slot), slotOwner: ref }
  throw Error('Check the buy offer number or the slot owner and index.')
}
