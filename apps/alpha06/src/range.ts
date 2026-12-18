// Keep token calculations in base units. A partial slider must never select a full payoff.
export function tokenSteps(max: bigint, min = 1n, partial = false) {
  if (min < 1n || max < min) return
  const first = Number((100n * min + max - 1n) / max)
  const last = partial ? 99 : 100
  if (first > last) return
  return {
    first,
    last,
    amount: (step: number) => (max * BigInt(step)) / 100n,
    position: (amount: bigint) => Number((amount * 100n + max - 1n) / max),
  }
}
