import type { Pair } from './model.ts'
import { lendingWindow } from './planning.ts'

// Home always registers a dated rule. Reinvestment and instant borrowing
// remain separate decisions. Never convert a missing date into a perpetual rule.
export function homeRule(
  pair: Pair,
  date: string,
  now: number,
  cap: bigint,
  min: bigint,
  rate: number,
  ltv: number,
  limit: number,
  floor: bigint | undefined,
  wait: bigint,
) {
  const term = lendingWindow(false, date, '', now)
  if (
    !term ||
    term.until < BigInt(Math.floor(now / 1000)) + 86400n + wait ||
    floor === undefined ||
    min < floor ||
    min <= 0n ||
    cap < min ||
    !Number.isInteger(rate) ||
    rate < 1 ||
    rate > 10000 ||
    !Number.isInteger(limit) ||
    !Number.isInteger(ltv) ||
    ltv < 1 ||
    ltv > limit ||
    limit > 10000
  )
    return
  return { ...term, pair, cap, min, rate, ltv }
}
