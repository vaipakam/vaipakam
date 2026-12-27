import { ALERT_SETTING_PARTS, readWaitingSettings, type AlertSettingPart } from '@vaipakam/lib/alertSettingsWaiting'
import type { AlertSettingsChange } from '../../../packages/lib/src/alertsMessage.ts'

export type Choice = 'unchanged' | 'on' | 'off'
export type Outflow = Choice | 'default'
export type Availability = 'absent' | 'unknown' | 'enabled' | 'disabled'

export function vaultAvailability(data: {fields: string[]; sending?: Record<string, unknown>}): Availability {
  if (!data.fields.includes('vault-outflow')) return 'absent'
  const sending = data.sending?.['vault-outflow']
  return sending === true ? 'enabled' : sending === false ? 'disabled' : 'unknown'
}

export function alertChange(levels: string[], due: Choice, vault: Outflow): AlertSettingsChange | undefined {
  const change: AlertSettingsChange = {}
  if (due !== 'unchanged') change.dueDateReminders = due === 'on'
  if (vault !== 'unchanged') change.vaultOutflowAlerts = vault
  if (levels.some(Boolean)) {
    // Reject input whose decimal digits would change in the signed message.
    if (levels.length !== 3 || levels.some(s => !/^\d+(\.\d+)?$/.test(s) ||
      !Number.isFinite(Number(s)) || String(Number(s)) !== s.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')))
      return
    const [warnHf, alertHf, criticalHf] = levels.map(Number)
    if (!(warnHf > alertHf && alertHf > criticalHf && criticalHf > 1)) return
    change.bands = {warnHf, alertHf, criticalHf}
  }
  return change
}

export function preferenceFields({bands, dueDateReminders, vaultOutflowAlerts}: AlertSettingsChange) {
  return {
    ...(bands && {warn_hf: bands.warnHf, alert_hf: bands.alertHf, critical_hf: bands.criticalHf}),
    ...(dueDateReminders !== undefined && {notify_maturity_approaching: dueDateReminders}),
    ...(vaultOutflowAlerts && {notify_vault_outflow: vaultOutflowAlerts === 'default' ? null : vaultOutflowAlerts === 'on'}),
  }
}

// Only the named HTTP responses from PUT /thresholds can confirm what
// happened. A transport status alone cannot distinguish a lost response
// from a refusal, and a repeated request cannot tell us its first outcome.
const refusals = {
  '400:invalid-json': 'invalid',
  '400:invalid-payload': 'invalid',
  '413:body-too-large': 'invalid',
  '400:chain-not-configured': 'network',
  '400:verification_failed': 'expired',
  '401:signature-required': 'signature',
  '401:verification_failed': 'signature',
  '409:request-already-used': 'repeat',
  '409:request-superseded': 'superseded',
  '409:push-unavailable': 'push',
  '429:rate-limited': 'limited',
  '429:verification_failed': 'limited',
  '503:rate-limit-binding-missing': 'unavailable',
  '503:rate-limit-unavailable': 'unavailable',
  '503:protection-unknown': 'protection',
  '503:verification-unavailable': 'unverified',
  '503:order-unavailable': 'unavailable',
  '503:outflow-unavailable': 'unavailable',
  '503:optout-unavailable': 'unavailable',
} as const

function validParts(fields: unknown): fields is AlertSettingPart[] {
  return Array.isArray(fields) && fields.every(field => ALERT_SETTING_PARTS.includes(field))
}

export function preferenceResult(status: number, body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'unknown'
  if (status === 200 && 'ok' in body && body.ok === true && !('error' in body)) {
    const raw = 'waiting' in body ? body.waiting : undefined
    const wait = readWaitingSettings(raw)
    if (!wait) return 'saved'
    // The shared reader falls back to all parts on malformed fields. Don't name
    // those as confirmed or present an unreadable response as immediate.
    if (!raw || typeof raw !== 'object' || !('fields' in raw) ||
        !validParts(raw.fields) || !raw.fields.length) return 'unknown'
    if (wait.effectiveAt !== null && wait.effectiveAt > 8640000000000) return 'unknown'
    const pending = [...new Set(wait.parts)]
    const saved = 'saved' in body && validParts(body.saved) ? body.saved : []
    // Health levels can be partly applied. Never claim the entire set changed.
    const applied = [...new Set(saved)].filter(part => !pending.includes(part))
    return { pending, applied, effectiveAt: wait.effectiveAt }
  }
  if ('ok' in body || !('error' in body) || typeof body.error !== 'string') return 'unknown'
  const key = status + ':' + body.error
  return Object.hasOwn(refusals, key) ? refusals[key as keyof typeof refusals] : 'unknown'
}
