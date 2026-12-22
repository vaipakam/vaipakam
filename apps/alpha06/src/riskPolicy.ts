export const levels = [
  ['Restricted', 'Only pairs in the protocol’s most restricted category.'],
  ['Liquid assets', 'Also allows other liquid pairs. Prices can move and liquidity can disappear.'],
  [
    'Custom assets',
    'Also allows hard-to-sell assets. Each high-risk pair needs separate consent. A default can leave the lender with collateral instead of repayment.',
  ],
] as const

export type AccessState = {
  chosen: number
  effective: number
  version: bigint
  accepted: bigint
  unlock: bigint
  strict: boolean
  until: bigint
  now: bigint
}

export function tierAction(s: AccessState, level: number) {
  if (!Number.isInteger(level) || level < 0 || level >= levels.length) throw Error('Unknown tier')
  if (level === s.chosen) {
    if (level === s.effective) return 'Current'
    if (s.accepted < s.version) return 'Reconfirm'
    return 'Pending'
  }
  if (level === s.effective) return 'Keep current'
  return level > s.effective ? 'Raise' : 'Lower'
}

export function strictState(s: AccessState) {
  return s.strict ? 'On' : s.until > s.now ? 'Turning off' : 'Off'
}

export function waitLabel(seconds: bigint) {
  return seconds === 0n
    ? 'immediately'
    : seconds % 60n === 0n
      ? 'after ' + seconds / 60n + ' min'
      : 'after ' + seconds + ' seconds'
}
