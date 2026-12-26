import {networkId} from './chains.ts'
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

type DueLoan = { id: number; borrower: boolean; status: number; due?: bigint }
export function repaymentDays<T extends DueLoan>(loans: T[]) {
  const groups = new Map<string, T[]>()
  for (const l of loans) {
    if (!l.borrower || l.status !== 0 || !l.due || l.due < 0n || l.due > 253402300799n) continue
    const day = new Date(Number(l.due) * 1000).toISOString().slice(0, 10)
    const rows = groups.get(day) ?? []
    rows.push(l)
    groups.set(day, rows)
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, rows]) => ({ day, rows: rows.sort((a, b) => Number(a.due! - b.due!)) }))
}

export function reminder(id: number | bigint, due: bigint, now: bigint) {
  const stamp = (v: bigint) => new Date(Number(v) * 1000).toISOString().replace(/[-:]/g, '').replace('.000', '')
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Vaipakam//Alpha06//EN',
    'BEGIN:VEVENT',
    'UID:' + networkId + '-' + (typeof id === 'bigint' ? 'borrowing-' : 'loan-') + id + '@vaipakam.com',
    'DTSTAMP:' + stamp(now),
    'DTSTART:' + stamp(due),
    'SUMMARY:Check loan repayment',
    'BEGIN:VALARM',
    'TRIGGER:-P1D',
    'ACTION:DISPLAY',
    'DESCRIPTION:Review repayment',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n')
}

export function durationLabel(language: string, value: number, unit: 'day' | 'hour' | 'minute' = 'day') {
  return new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'long' }).format(value)
}

export function localCutoff(language: string, cutoff: bigint) {
  return new Intl.DateTimeFormat(language, {
    dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23', calendar: 'gregory',
  }).format(Number(cutoff) * 1000)
}

export function timeRemaining(language: string, seconds: number) {
  const minutes = Math.ceil(seconds / 60)
  const hours = Math.floor(minutes / 60)
  if (!hours) return durationLabel(language, minutes, 'minute')
  const rest = minutes % 60
  return durationLabel(language, hours, 'hour') + (rest ? ' ' + durationLabel(language, rest, 'minute') : '')
}
