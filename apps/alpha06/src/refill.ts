export type Limits = { trigger: bigint; target: bigint; keep: bigint; maximum: bigint; daily: bigint; expires: bigint }
export type RefillView = {
  limits: Limits
  spendable: bigint
  reserved: bigint
  spent: bigint
  amount: bigint
  next: bigint
  live: boolean
  sharedDaily: bigint
  sharedKeep: bigint
}

export function preview(l: Limits, v: RefillView, now: bigint, pendingTopUp = false) {
  if (
    !l.trigger ||
    l.target < l.trigger ||
    !l.maximum ||
    l.maximum > l.daily ||
    l.expires <= now ||
    Object.values(l).some((x) => x < 0n || x >= 2n ** 128n) ||
    (v.sharedDaily && (l.daily !== v.sharedDaily || l.keep !== v.sharedKeep))
  )
    return null
  if (pendingTopUp && v.reserved > 0n) return 0n
  const amounts = [l.target - v.reserved, l.maximum, v.spendable - l.keep, l.daily - v.spent]
  const smallest = amounts.reduce((a, b) => (a < b ? a : b))
  return v.next > now || v.reserved >= l.trigger || smallest <= 0n ? 0n : smallest
}
