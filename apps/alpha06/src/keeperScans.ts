export const actions = {
  payments: 'Payments',
  topUp: 'Collateral top-ups',
  extend: 'Renewal',
} as const
type Step = keyof typeof actions
export const steps = Object.keys(actions) as Step[]

export function observation(data: unknown, diamond: string, step: Step | 'owner alerts', now: number) {
  if (
    !data ||
    typeof data !== 'object' ||
    !('chainId' in data) ||
    data.chainId !== 84532 ||
    !('steps' in data) ||
    !Array.isArray(data.steps)
  )
    return
  const pass =
    step === 'owner alerts' ? 'protectedAccount' : step === 'extend' ? 'autoLifecycle' : 'standingInstructions'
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
  if (row.armed === true && row.running === true) return { scanned: true, at: Number(row.observedAt) }
  if (row.armed === false && row.running === false) return { scanned: false, at: Number(row.observedAt) }
}
