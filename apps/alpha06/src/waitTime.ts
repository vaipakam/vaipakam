import {network} from './chains.ts'
// Local clock is only for the estimate. Only the protocol can grant access.
export function localTime(at: bigint, locale?: string) {
  return new Date(Number(at) * 1000).toLocaleString(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  })
}
export function remaining(at: bigint, nowMs: number) {
  const seconds = Math.ceil(Number(at) - nowMs / 1000)
  if (seconds <= 0) return 'Recheck on ' + network.name + ' to confirm availability.'
  if (seconds < 60) return 'Less than a minute remaining'
  const minutes = Math.ceil(seconds / 60)
  return minutes < 60
    ? 'About ' + minutes + ' min remaining'
    : 'About ' + Math.floor(minutes / 60) + ' hr ' + (minutes % 60) + ' min remaining'
}
