import { parse, exact, pct } from './model.ts'
export type Rules = {
  topUpTriggerHf: bigint
  topUpTargetHf: bigint
  payInterest: boolean
  repayAtDue: boolean
  repayLeadSeconds: number
}
export type Bounds = {
  triggerMinHf: bigint
  triggerMaxHf: bigint
  targetMaxHf: bigint
  minMarginHf: bigint
  topUpIntervalSeconds: number
}
export type Caps = {
  enabled: boolean
  minRateBps: number
  maxRateBps: number
  maxNewExpiry: bigint
  maxExtensionFee: bigint
}
export function validate(r: Rules, c: Bounds, renew: boolean) {
  if (r.repayAtDue && renew) return 'Turn off borrower renewal before enabling full repayment.'
  if (r.repayAtDue && (!Number.isInteger(r.repayLeadSeconds) || r.repayLeadSeconds < 0 || r.repayLeadSeconds > 86400))
    return 'Choose 0 to 86,400 whole seconds.'
  const t = r.topUpTriggerHf
  if (
    (t || r.topUpTargetHf) &&
    (t < c.triggerMinHf || t > c.triggerMaxHf || r.topUpTargetHf < t + c.minMarginHf || r.topUpTargetHf > c.targetMaxHf)
  )
    return 'Check both health levels and the required gap.'
}
export function limits(min: string, max: string, end: string, fee: string, after: bigint): Caps | undefined {
  const valid = (v: string, d: number) =>
    parse(v, d) > 0n || (/^0+(\.0+)?$/.test(v) && (v.split('.')[1]?.length ?? 0) <= d)
  const expiry = Date.parse(end + 'T23:59:59Z')
  if (
    !valid(min, 2) ||
    !valid(max, 2) ||
    !valid(fee, 18) ||
    parse(min, 2) > parse(max, 2) ||
    parse(max, 2) > 10000n ||
    !Number.isFinite(expiry) ||
    BigInt(expiry / 1000) <= after
  )
    return
  return {
    enabled: true,
    minRateBps: Number(parse(min, 2)),
    maxRateBps: Number(parse(max, 2)),
    maxNewExpiry: BigInt(expiry / 1000),
    maxExtensionFee: parse(fee),
  }
}
// Contract deadlines are UTC seconds. A sentinel beyond the JS Date range has no displayable date.
export const stamp = (t: bigint) =>
  t < 0n || t > 8640000000000n ? '—' : new Date(Number(t) * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC')
export const summary = (c: Caps, labels: {end: string; fee: string; off: string}, coin?: string) =>
  c.enabled
    ? pct(c.minRateBps) +
      ' – ' +
      pct(c.maxRateBps) +
      ' APR · ' + labels.end + ' ' +
      stamp(c.maxNewExpiry) +
      (coin ? ' · ' + labels.fee + ' ' + exact(c.maxExtensionFee) + ' ' + coin : '')
    : labels.off
export const describe = (r: Rules) =>
  [
    r.payInterest ? 'Pay periodic interest' : 'Periodic interest off',
    r.repayAtDue ? 'Repay in full starting ' + r.repayLeadSeconds + ' seconds before maturity' : 'Full repayment off',
    r.topUpTriggerHf ? 'Top up below ' + exact(r.topUpTriggerHf) + ' toward ' + exact(r.topUpTargetHf) : 'Top-ups off',
  ].join(' · ')

// One simultaneous top-up per active loan, at the configured trigger.
// Assume unchanged debt and linear collateral value. Round up each loan.
export function cushion(amounts: bigint[], rule: Pick<Rules, 'topUpTriggerHf' | 'topUpTargetHf'>, reserved: bigint) {
  const { topUpTriggerHf: t, topUpTargetHf: h } = rule
  if (!amounts.length || amounts.some((x) => x <= 0n) || !t || h <= t) return
  const target = amounts.reduce((sum, x) => sum + (x * (h - t) + t - 1n) / t, 0n)
  return { target, gap: target > reserved ? target - reserved : 0n }
}

// Hold debt and the liquidation threshold constant for a price illustration.
export function stressedHealth(hf?: bigint) {
  if (hf === undefined || hf < 0n || hf > 100n * 10n ** 18n) return
  return (hf * 9n) / 10n
}

export function refill(gap: bigint, wallet: bigint) {
  const deposit = gap < wallet ? gap : wallet
  return { deposit, remaining: gap - deposit }
}
