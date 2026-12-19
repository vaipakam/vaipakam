// Base Sepolia rejects fills at or after expiresAt. A UTC day plus N whole
// days stays in one UTC day even across local DST changes.
const day = 86400n
export type Schedule = { due: string; cutoff: bigint }
export function schedule(due: string, days: number, earlier = ''): Schedule | undefined {
  if (!Number.isInteger(days) || days < 1 || days > 365 || !/^\d{4}-\d\d-\d\d$/.test(due)) return
  const midnight = Date.parse(due + 'T00:00:00Z')
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== due) return
  const start = BigInt(midnight / 1000) - BigInt(days) * day
  if (earlier && !/^([01]\d|2[0-3]):[0-5]\d$/.test(earlier)) return
  const [h, m] = earlier.split(':').map(Number)
  return { due, cutoff: start + (earlier ? BigInt(h * 3600 + m * 60) : day) }
}
export function usable(s: Schedule, days: number, now: bigint, age: bigint) {
  const last = schedule(s.due, days)?.cutoff
  return last !== undefined && now >= last - day && s.cutoff <= last && s.cutoff > now + age
}
export function displayTime(value: bigint) {
  const date = new Date(Number(value) * 1000)
  return date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC (' + date.toLocaleString() + ' local)'
}
