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

// A forced sale must still be in range when mined, including accrued interest.
// Keep the reviewed amount fixed through confirmation, even on a new block.
export function settlementAmount(sell: bigint, maxSell: bigint, reviewed?: bigint) {
  const buffered = sell + sell / 10000n
  const amount = reviewed ?? (buffered < maxSell ? buffered : maxSell)
  if (amount < sell || amount > maxSell || (!sell && amount))
    throw Error('Sale quote changed. Review settlement again.')
  return amount
}

export type BuyerSource = { kind: number; ref: string; slot: string }
export function orderedSources(sources: BuyerSource[]) {
  if (!sources.length || sources.length > 8) throw Error('Select one to eight alternatives.')
  const parsed = sources.map((s) => buyer(s.kind, s.ref, s.slot))
  if (
    new Set(parsed.map((s) => [s.kind, s.slotOwner.toLowerCase(), s.slot, s.offerId].join('/'))).size !== parsed.length
  )
    throw Error('Duplicate buyer source.')
  return parsed
}
export function buyerLabel(s: BuyerSource) {
  return s.kind === 1
    ? 'Buy offer #' + s.ref
    : (s.kind === 2 ? 'Buying' : 'Takeover') + ' slot ' + s.slot + ' · ' + s.ref
}

export function instructionTimes(start: string, hours: string, at: bigint, maturity: bigint) {
  if (!/^\d{1,4}$/.test(start) || !/^\d{1,4}$/.test(hours) || !Number(hours))
    throw Error('Enter whole hours and a positive duration.')
  const earliest = at + BigInt(start) * 3600n
  const end = earliest + BigInt(hours) * 3600n
  if (end > at + 90n * 86400n || end > maturity) throw Error('End within 90 days and no later than maturity.')
  return { earliest: start.match(/^0+$/) ? 0n : earliest, end }
}

export function releaseHealth(hf: bigint | undefined, held: bigint, left: bigint) {
  if (!hf || hf < 0n || hf >= (1n << 256n) - 1n || left <= 0n || left >= held) return
  return { before: hf, after: (hf * left) / held }
}

export function releaseBalance(held: bigint, limit: bigint | undefined, amount: bigint) {
  if (limit === undefined || amount <= 0n || amount >= held || amount > limit) return
  return held - amount
}
export function installment(
  principal: bigint,
  amount: bigint,
  q: { refusal: string; interestCharged: bigint; lateFee: bigint; payerTotal: bigint; remainingAfter: bigint },
) {
  if (
    q.refusal !== '0x' ||
    amount <= 0n ||
    amount >= principal ||
    q.remainingAfter !== principal - amount ||
    q.interestCharged < q.lateFee ||
    q.payerTotal !== amount + q.interestCharged
  )
    return
  return q
}

export function payoffParts(principal: bigint, total: bigint | undefined, at: bigint, due: bigint) {
  if (principal <= 0n || total === undefined || total < principal || due <= 0n) return
  return { label: at > due ? 'Interest and late charges' : 'Interest due', amount: total - principal }
}

export function recordedClaim(
  record: { claimKnown: boolean; claimableNow: { asset: string; amount: bigint } } | undefined,
  loan: { principalAsset: string; collateralAsset: string },
  pair: { coin: string; pledge: string },
) {
  if (!record?.claimKnown) return
  const { asset, amount } = record.claimableNow
  const address = asset.toLowerCase()
  if (address === loan.principalAsset.toLowerCase()) return { amount, symbol: pair.coin }
  if (address === loan.collateralAsset.toLowerCase()) return { amount, symbol: pair.pledge }
  if (address === zeroAddress && amount === 0n) return { amount, symbol: '' }
}
