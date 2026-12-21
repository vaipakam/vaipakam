// Scale the contract's opening bounds, rounding debt down and collateral up.
// Only tiered bounds use the returned opening cap as their denominator.
export function draftAmount(lend: boolean, target: bigint, cap: bigint, floor: bigint, maximum: bigint) {
  if (target < 1n || target > cap || cap > 10000n || floor <= 0n || maximum <= 0n || maximum === (1n << 256n) - 1n)
    return
  const n = lend ? (floor * cap + target - 1n) / target : (maximum * target) / cap
  return n > 0n && n < 10n ** 54n ? n : undefined
}
