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
export const stamp = (t: bigint) => new Date(Number(t) * 1000).toUTCString()
export const summary = (c: Caps, coin?: string) =>
  c.enabled
    ? pct(c.minRateBps) +
      ' – ' +
      pct(c.maxRateBps) +
      ' APR · latest end ' +
      stamp(c.maxNewExpiry) +
      (coin ? ' · fee up to ' + exact(c.maxExtensionFee) + ' ' + coin + ' each time' : '')
    : 'Off'
export const describe = (r: Rules) =>
  [
    r.payInterest ? 'Pay periodic interest' : 'Periodic interest off',
    r.repayAtDue ? 'Repay in full starting ' + r.repayLeadSeconds + ' seconds before maturity' : 'Full repayment off',
    r.topUpTriggerHf ? 'Top up below ' + exact(r.topUpTriggerHf) + ' toward ' + exact(r.topUpTargetHf) : 'Top-ups off',
  ].join(' · ')

// A missing feed says nothing about the resolution of a match.
// Health and payment alerts re-arm after the condition clears.
export function alertChanges(previous: string[], current: string[], hasFeed: boolean) {
  const active = new Set(current)
  if (!hasFeed) for (const k of previous) if (k.startsWith('match')) active.add(k)
  const seen = new Set(previous)
  return { keys: [...active], notify: current.some((k) => !seen.has(k)) }
}
