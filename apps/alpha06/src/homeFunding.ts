import type { Address } from 'viem'
import { draftMetrics, type Prices } from './ltv.ts'

export type FundedRule = {
  owner: Address
  slot: number
  balance: bigint
  couldFill: bigint
  maxExposure: bigint
  livePrincipal: bigint
  minFillAmount: bigint
  minRateBps: bigint
  maxDurationDays: number
  maxInitLtvBps: number
  lendUntil: bigint
  acceptsProRata: boolean
  requiresKeeperAuth: boolean
}

export type FundingBook = { timestamp: bigint; prices: Prices; rules: FundedRule[]; limited: boolean }
type Request = { account: Address; amount: bigint; minimum: bigint; collateral: bigint; apr: number; dueBy: number }

// Indicative only. previewIntent needs the ID of an already posted request.
// Never add two slots drawing on the same lender's balance.
export function fundingOptions(book: FundingBook, q: Request) {
  const { amount, minimum, collateral, apr, dueBy } = q
  if (
    minimum <= 0n ||
    minimum > amount ||
    !Number.isSafeInteger(apr) ||
    apr < 1 ||
    apr > 10000 ||
    !Number.isSafeInteger(dueBy)
  )
    return []
  const days = (BigInt(dueBy) - book.timestamp) / 86400n
  if (days < 1n || days > 365n) return []
  const maturity = book.timestamp + days * 86400n
  const seen = new Set<string>()
  return book.rules
    .flatMap((rule) => {
      if (
        rule.owner.toLowerCase() === q.account.toLowerCase() ||
        !rule.acceptsProRata ||
        rule.requiresKeeperAuth ||
        rule.minRateBps < 0n ||
        rule.minRateBps > BigInt(apr) ||
        rule.maxDurationDays < days ||
        (rule.lendUntil !== 0n && rule.lendUntil < maturity) ||
        rule.maxInitLtvBps < 1 ||
        rule.maxInitLtvBps > 10000 ||
        rule.minFillAmount <= 0n ||
        rule.couldFill > rule.balance ||
        rule.couldFill + rule.livePrincipal > rule.maxExposure
      )
        return []
      const size = rule.couldFill < amount ? rule.couldFill : amount
      if (size < minimum || size < rule.minFillAmount) return []
      // Round the draft's proportional pledge down for a conservative screen.
      const risk = draftMetrics(book.prices, size, (collateral * size) / amount, 10000)
      if (!risk || risk.target > rule.maxInitLtvBps) return []
      return [{ owner: rule.owner, slot: rule.slot, size, floor: minimum > rule.minFillAmount ? minimum : rule.minFillAmount, rate: Number(rule.minRateBps) }]
    })
    .sort((a, b) => a.rate - b.rate || (a.size === b.size ? a.slot - b.slot : a.size > b.size ? -1 : 1))
    .filter((row) => {
      const key = row.owner.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, 10)
}

// Each displayed lender contributes at most one fill. Each subset supports
// an interval [sum of minima, sum of caps]. At most 2^10 subsets.
export function potentialFunding(rows: { floor: bigint; size: bigint }[], amount: bigint) {
  let best = 0n
  function visit(start: number, low: bigint, high: bigint) {
    if (high > best) best = high < amount ? high : amount
    for (let i = start; i < Math.min(rows.length, 10) && best < amount; i++) {
      const { floor, size } = rows[i]
      if (floor > 0n && floor <= size && low + floor <= amount) visit(i + 1, low + floor, high + size)
    }
  }
  visit(0, 0n, 0n)
  return best
}

// The account-opening guard always applies. The pair check does not
// inspect the protocol switch itself.
export function fundingAllowed(current: boolean, canOpen: boolean, gated: boolean, pairAllowed: boolean) {
  return current && canOpen && (!gated || pairAllowed)
}

// getSlotReadyAt incorporates both terms age and the post-pause delay.
export function slotReady([readyAt, paused]: [bigint, boolean], now: bigint) {
  return !paused && now >= readyAt
}
