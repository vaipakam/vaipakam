import { pairs, parse, type Pair, type Quote } from './model.ts'
import { exclusion, termDays } from './planning.ts'

export type HomeSearch = {
  pair: Pair
  lend: boolean
  amount: string
  apr: string
  date: string
  security: string
  complete: boolean
}

export function initialLimits(home?: HomeSearch, market?: Pair) {
  return {
    home,
    coin: String(home?.pair.coin ?? market?.coin ?? ''),
    low: home && !home.lend ? home.amount : '',
    high: home?.amount ?? '',
  }
}

export type Limits = ReturnType<typeof initialLimits>

export function amountFilter({ home, coin, low, high }: Limits, account?: string, now = Date.now()) {
  const min = parse(low),
    max = parse(high)
  const bounded = !!(low || high)
  const invalid = (low && !min) || (high && !max) || !!(max && min > max)
  const days = home?.complete ? termDays(home.date, now) : 0
  const error = invalid ? 'range' : home?.complete && !days ? 'date' : undefined
  const accepts = (row: Quote) => {
    if (error || (coin && !pairs.some((p) => p.coin === coin && p.id === row.pair))) return false
    if (
      bounded &&
      (!coin ||
        row.filled ||
        row.direct <= 0n ||
        row.direct > row.open ||
        row.direct < min ||
        (max && row.direct > max))
    )
      return false
    if (!home) return true
    if (row.pair !== home.pair.id) return false
    return (
      !home.complete ||
      !exclusion(
        row,
        {
          lend: home.lend,
          pair: home.pair.id,
          account,
          days,
          apr: Number(parse(home.apr, 2)),
          collateral: home.lend ? 0n : parse(home.security),
          amount: 0n,
        },
        Math.floor(now / 1000),
      )
    )
  }
  return { error, accepts }
}
