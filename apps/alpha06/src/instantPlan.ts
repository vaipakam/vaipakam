import { assets, type Pair } from './model.ts'
import type { Address } from 'viem'

export type Terms = { pair: Pair; amount: bigint; collateral: bigint; days: number; apr: number }
export type Source = { owner: Address; slot: number }
export type Fill = { amount: bigint; collateral: bigint; rateBps: bigint; loanId: bigint; sourceIndex: bigint }
export type Preview = readonly [Fill[], unknown[], bigint, bigint, bigint]

export function instantArgs(t: Terms, s: Source, validUntil: bigint, ack = false) {
  if (
    t.amount <= 0n ||
    t.collateral <= 0n ||
    !Number.isInteger(t.days) ||
    t.days < 1 ||
    t.days > 365 ||
    !Number.isInteger(t.apr) ||
    t.apr <= 0 ||
    t.apr > 10000
  )
    throw Error('Enter a date, principal, collateral and APR limit.')
  return [
    {
      lendingAsset: assets[t.pair.coin],
      collateralAsset: assets[t.pair.pledge],
      amountWanted: t.amount,
      collateralOffered: t.collateral,
      termDays: t.days,
      kind: 0,
      maxRateBps: BigInt(t.apr),
      allowsPartialRepay: true,
      minTotal: t.amount,
      validUntil,
      riskAndTermsConsent: true,
      rateFarFromAverageAcknowledged: ack,
      borrowingId: 0n,
    },
    [{ owner: s.owner, slot: s.slot, kind: 0, offerId: 0n }],
  ] as const
}

export function fullQuote(t: Terms, [fills, skips, received, vault, wallet]: Preview) {
  const f = fills[0]
  if (
    fills.length !== 1 ||
    skips.length ||
    received !== t.amount ||
    f.amount !== t.amount ||
    f.sourceIndex !== 0n ||
    f.collateral !== t.collateral ||
    vault + wallet !== t.collateral ||
    f.rateBps > BigInt(t.apr)
  )
    return
  return { vault, wallet, rate: Number(f.rateBps) }
}

export function instantBlock(enabled: boolean, eligible: boolean, open: boolean) {
  if (!eligible) return 'Instant borrowing requires two qualifying assets. Use posted offers or Set rate.'
  if (!enabled || !open) return 'Instant borrowing is paused or disabled.'
}

// LibRiskMath.minCollateralForLtvCap rounds up at each conversion.
export function requiredValue(debt: bigint, cap: number) {
  if (cap <= 0 || cap > 10000) throw Error('Invalid rule limit.')
  return (debt * 10000n + BigInt(cap) - 1n) / BigInt(cap)
}
