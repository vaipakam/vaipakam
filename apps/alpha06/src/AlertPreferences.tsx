import { preferenceLabels } from './preferenceLabels.ts'
import { translate } from './language.ts'
import { DisplayLanguage } from './displayContext.ts'
import { Help } from './help/Guide.tsx'
import { delayCopy, preferenceMessages } from './preferenceMessages.ts'
import { useContext, useEffect, useRef, useState } from 'react'
import type { Address, EIP1193Provider } from 'viem'
import { buildAlertSettingsMessage, newRequestKey, requestKeyHash } from '../../../packages/lib/src/alertsMessage.ts'
import { network, networkId } from './chains.ts'
import { clients } from './protocol.ts'
import { agent } from './channels.ts'
import { available, options } from './channelService.ts'
import { alertChange, preferenceFields, preferenceResult, type Availability, type Choice, type Outflow } from './alertPreferences.ts'

const labels = {unchanged: 'Keep unchanged', on: 'On', off: 'Off', default: 'Default'} as const
const empty = ['', '', '']

export function AlertPreferences({wallet, provider, availability, busy, wait, signal}: {
  wallet: Address
  provider: EIP1193Provider
  availability: Availability
  busy: boolean
  wait: (busy: boolean) => void
  signal: AbortSignal
}) {
  const language = useContext(DisplayLanguage)
  const [levels, setLevels] = useState(empty)
  const [due, setDue] = useState<Choice>('unchanged')
  const [vault, setVault] = useState<Outflow>('unchanged')
  const [review, setReview] = useState(false)
  const copy = delayCopy[language]
  const [status, setStatus] = useState<string | Extract<ReturnType<typeof preferenceResult>, object>>('')
  const waiting = 'Waiting for confirmation…'
  const t = (key: keyof typeof preferenceLabels) => preferenceLabels[key][language]
  const receipt = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLLegendElement>(null)
  useEffect(() => {
    if (status && status !== waiting) receipt.current?.focus()
  }, [status])
  useEffect(() => {
    if (review) heading.current?.focus()
  }, [review])
  const change = alertChange(levels, due, vault)
  const bands = change?.bands
  const summary = [
    bands && `${copy['health-levels']} · ${t('Warning')} ${bands.warnHf}, ${t('Alert')} ${bands.alertHf}, ${t('Critical')} ${bands.criticalHf}`,
    due !== 'unchanged' && copy['due-date-reminders'] + ' · ' + t(labels[due]),
    vault !== 'unchanged' && copy['vault-outflow'] + ' · ' + t(labels[vault]),
  ].filter(Boolean).join('. ')

  async function save() {
    if (!change || !summary || busy || !review) return
    wait(true)
    let submitted = false
    setStatus(waiting)
    try {
      const current = await available(signal)
      if (vault !== 'unchanged' && current !== availability) {
        setStatus(t('Vault alert availability changed. Reopen settings for the latest status.'))
        return
      }
      const session = clients(provider, wallet)
      await session.guard()
      signal.throwIfAborted()
      const requestKey = newRequestKey()
      const issuedAt = Math.floor(Date.now() / 1000)
      const message = buildAlertSettingsMessage(wallet, networkId, change, issuedAt, requestKeyHash(requestKey))
      const signature = await session.wallet.signMessage({message})
      await session.guard()
      signal.throwIfAborted()
      submitted = true
      const res = await fetch(agent + '/thresholds', {
        ...options, method: 'PUT', headers: {'Content-Type': 'application/json'},
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        body: JSON.stringify({wallet, chain_id: networkId, issuedAt, requestKey, signature, ...preferenceFields(change)}),
      })
      const result = preferenceResult(res.status, await res.json())
      if (typeof result === 'string' && result !== 'saved') {
        setStatus(preferenceMessages[result][language])
        return
      }
      const detail = vault !== 'unchanged' && current === 'disabled'
        ? t('Vault outflow preference saved, not sending yet.') : t('Sending depends on service availability.')
      setStatus(typeof result === 'object' ? result : t('Saved on') + ' ' + network.name + '. ' + summary + '. ' + detail)
      setLevels(empty)
      setDue('unchanged')
      setVault('unchanged')
      setReview(false)
    } catch {
      setStatus(submitted ? preferenceMessages.unknown[language] : t('Request stopped before submission. No settings sent.'))
    } finally {
      wait(false)
    }
  }

  return (
    <details className="alertPreferences" onChange={() => setStatus('')}>
      <summary>{t('Alert preferences')}</summary>
      <p>{network.name} · {t('Applies to Telegram and Push where enabled. Browser alerts are separate.')}</p>
      <p>{t('Saved values cannot be read here yet. Only changes you sign will be sent.')}</p>
      <fieldset disabled={busy}>
        <legend ref={heading} tabIndex={-1}>{review ? t('Review changes') : t('Loan alerts')}<Help topic="settings/alert-saves" /></legend>
        {review ? <>
          <strong>{network.name}</strong>
          <small><bdi dir="ltr">{wallet.slice(0, 22)}<wbr />{wallet.slice(22)}</bdi></small>
          <p>{summary}</p>
          <small>{copy.notice}</small>
          <small>{t('One wallet signature. No funds move. Other settings stay unchanged.')}</small>
        </> : <>
          <strong>{t('Health-factor levels')}</strong>
          <small>{t('Leave all three blank to keep the current levels. Health warnings cannot be switched off.')}</small>
          <section className="alertLevels">
            {(['Warning', 'Alert', 'Critical'] as const).map((label, i) => (
              <label key={label}>{t(label)}
                <input inputMode="decimal" maxLength={32} autoComplete="off" value={levels[i]}
                  onChange={e => setLevels(levels.map((v, j) => i === j ? e.target.value : v))} />
              </label>
            ))}
          </section>
          <small role={change ? undefined : 'alert'}>{t('Enter three decreasing numbers above 1, with the warning level highest.')}</small>
          <label>{copy['due-date-reminders']}
            <select value={due} onChange={e => setDue(e.target.value as Choice)}>
              <option value="unchanged">{t('Keep unchanged')}</option><option value="on">{t('On')}</option><option value="off">{t('Off')}</option>
            </select>
          </label>
          <small>{t('Includes upcoming payments and warnings before grace ends.')}</small>
          {availability !== 'absent' && <label>{copy['vault-outflow']}
            <select value={vault} onChange={e => setVault(e.target.value as Outflow)}>
              <option value="unchanged">{t('Keep unchanged')}</option><option value="default">{t('Default')}</option>
              <option value="on">{t('On')}</option><option value="off">{t('Off')}</option>
            </select>
          </label>}
        </>}
        {review && due !== 'unchanged' && <small>{copy['due-date-reminders']} · {t('Includes upcoming payments and warnings before grace ends.')}</small>}
        {availability !== 'absent' && (!review || vault !== 'unchanged') && <>
          <small>{t('Default covers outflows only while protected. On includes outflows without protection. Both include delegation and vault code changes. Off stops all three.')}</small>
          {availability === 'disabled' && <strong>{t('Vault outflow sending is off. Preferences can still be saved.')}</strong>}
          {availability === 'unknown' && <small>{t('Vault outflow sending status is unknown.')}</small>}
        </>}
        <small>{t('Protection, Terms and fallback deadline notices stay unchanged. Saving does not enable a channel.')}</small>
        {review ? <div>
          <button type="button" onClick={() => {setReview(false); setStatus('')}}>{t('Edit')}</button>
          <button type="button" className="primary" onClick={save}>{t('Sign and save')}</button>
        </div> : <button type="button" className="primary" disabled={!change || !summary} onClick={() => setReview(true)}>{t('Review changes')}</button>}
        <div ref={receipt} tabIndex={-1} role="status" aria-atomic="true">
          {typeof status === 'string' ? (status === waiting ? translate(language, waiting) : status) : <div className="alertDelay">
            <strong>{copy.pending} · <bdi>{network.name}</bdi></strong>
            <ul>{status.pending.map(part => <li key={part}>{copy[part]}</li>)}</ul>
            <small>{status.effectiveAt === null ? copy.unknown : <>
              {copy.scheduled} · <bdi>{new Date(status.effectiveAt * 1000).toLocaleString(language, {
                dateStyle:'medium', timeStyle:'long', timeZone:'UTC',
              })}</bdi>
            </>}</small>
            {status.applied.length > 0 && <small>{copy.applied} · {status.applied.map(part => copy[part]).join(' · ')}</small>}
          </div>}
        </div>
      </fieldset>
    </details>
  )
}
