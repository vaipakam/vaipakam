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
