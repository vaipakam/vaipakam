import { parseAbi } from 'viem'

export const refillAbi = parseAbi([
  'struct Limits {uint128 trigger; uint128 target; uint128 keep; uint128 maximum; uint128 daily; uint64 expires;}',
  'struct RefillView {Limits limits; uint256 spendable; uint256 reserved; uint256 spent; uint256 amount; uint64 next; bool live; uint128 sharedDaily; uint128 sharedKeep;}',
  'function previewRefill(uint256) view returns (RefillView)',
  'function setRefill(uint256,Limits)',
  'function revokeRefill(uint256)',
])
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

export function preview(l: Limits, v: RefillView, now: bigint) {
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
  const amounts = [l.target - v.reserved, l.maximum, v.spendable - l.keep, l.daily - v.spent]
  const smallest = amounts.reduce((a, b) => (a < b ? a : b))
  return v.reserved >= l.trigger || smallest <= 0n ? 0n : smallest
}
