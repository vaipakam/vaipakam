import {networkId} from './chains.ts'
export const actions = {
  payments: 'Payments',
  topUp: 'Collateral top-ups',
  extend: 'Renewal',
} as const
type Step = keyof typeof actions
export const steps = Object.keys(actions) as Step[]

export function observation(data: unknown, diamond: string, step: Step | 'owner alerts' | 'roll', now: number, chain: number = networkId) {
  if (
    !data ||
    typeof data !== 'object' ||
    !('chainId' in data) ||
    data.chainId !== chain ||
    !('steps' in data) ||
    !Array.isArray(data.steps)
  )
    return
  const pass =
    step === 'roll' ? 'matcher' : step === 'owner alerts' ? 'protectedAccount' : step === 'extend' ? 'autoLifecycle' : 'standingInstructions'
  const matches = data.steps.filter((row) => row?.pass === pass && row.step === step)
  if (matches.length !== 1) return
  const row = matches[0]
  if (
    typeof row.diamond !== 'string' ||
    row.diamond.toLowerCase() !== diamond.toLowerCase() ||
    !Number.isSafeInteger(row.observedAt) ||
    row.observedAt <= 0 ||
    row.observedAt > now ||
    now - row.observedAt > 900
  )
    return
  const reasons = new Map([
    ['GAS_TOKEN_UNCONFIGURED','Network fee token is not configured.'],
    ['GAS_PRICE_UNAVAILABLE','Network fee price unavailable.'],
    ['FEE_MODEL_UNSUPPORTED','Network fee calculation unsupported.'],
  ])
  const reason = reasons.get(row.reason)
  const detail = reason ? { reason } : {}
  if (row.armed === true && row.running === true) return { scanned: true, at: Number(row.observedAt), ...detail }
  if (row.armed === false && row.running === false) return { scanned: false, at: Number(row.observedAt), ...detail }
}

export function protectionAdvice(scan: ReturnType<typeof observation>, planned: number, skipped: number) {
  if (skipped) return 'A top-up was skipped in the current preview. Collateral remains subject to liquidation.'
  if (planned) return 'The current preview includes a top-up. Refresh to verify that collateral actually increased.'
  if (!scan?.scanned) return 'No recent top-up scan verified. Collateral can still be liquidated.'
  return 'No top-up is planned in this snapshot. The loan remains subject to liquidation.'
}
