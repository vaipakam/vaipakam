import { agent, validFields } from './channels.ts'
import { vaultAvailability } from './alertPreferences.ts'

export const options = { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' } as const
export async function available(signal: AbortSignal) {
  const res = await fetch(agent + '/thresholds/fields', {
    ...options,
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  })
  const data = await res.json()
  if (!res.ok || !validFields(data)) throw Error()
  return vaultAvailability(data)
}
