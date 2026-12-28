import { preferenceLabels } from './preferenceLabels.ts'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { useContext, useEffect, useState } from 'react'
import type { Address, EIP1193Provider } from 'viem'
import {
  alertPhraseProblem,
  alertPhraseFingerprint,
  ALERT_MARKER_NONE,
  ALERT_MARKERS,
  buildAlertPhraseMessage,
  buildAlertPhraseClearMessage,
  buildTelegramLinkMessage,
  buildTelegramTestMessage,
  buildTelegramUnlinkMessage,
  buildTelegramStatusMessage,
  newRequestKey,
  requestKeyHash,
} from '../../../packages/lib/src/alertsMessage.ts'
import { clients } from './protocol.ts'
import { network, networkId } from './chains.ts'
import { agent, configured, paths, answer, markerChoice, type Action, type events } from './channels.ts'
import { useWalletProvider } from './walletContext.ts'
import { AlertPreferences } from './AlertPreferences.tsx'
import { available, options } from './channelService.ts'
import { type Availability } from './alertPreferences.ts'
import { Help } from './help/Guide.tsx'

const allowed = configured(import.meta.env.VITE_ALERT_PREFERENCES, import.meta.env.VITE_AGENT_ORIGIN, networkId)
const key = (wallet: string) => 'alpha06:events:' + networkId + ':' + wallet.toLowerCase()
const changed = 'alpha06:notification-settings'
function usePreferences(wallet: string) {
  const [prefs, set] = useState({ history: false, browser: false })
  useEffect(() => {
    function refresh() {
      try {
        const stored = localStorage.getItem(key(wallet))
        set({ history: stored === 'history' || stored === 'both', browser: stored === 'both' })
      } catch {
        set({ history: false, browser: false })
      }
    }
    refresh()
    window.addEventListener(changed, refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener(changed, refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [wallet])
  return prefs
}

export function RecentEvents(props: Parameters<typeof EventFeed>[0]) {
  return allowed ? <EventFeed {...props} /> : null
}
function EventFeed({ wallet, rows, visible }: { wallet: string; rows: ReturnType<typeof events>; visible: boolean }) {
  const { browser, history } = usePreferences(wallet)
  useEffect(() => {
    if (!browser || document.hidden) return
    const name = key(wallet) + ':last'
    try {
      const previous = localStorage.getItem(name)
      const last = Number(previous)
      const latest = Math.max(0, ...rows.map((r) => r.id))
      if (
        previous !== null &&
        latest > last &&
        Notification.permission === 'granted' &&
        localStorage.getItem(key(wallet)) === 'both'
      ) {
        const n = new Notification('Vaipakam', {
          body: 'New activity on ' + network.name + '.',
          tag: 'alpha06-events-' + networkId,
        })
        n.onclick = () => {
          window.focus()
          location.hash = '/activity/alerts'
          n.close()
        }
      }
      localStorage.setItem(name, String(Math.max(latest, last)))
    } catch {
      /* The in-app records remain available. */
    }
  }, [wallet, rows, browser])
  if (!visible || !history) return null
  return (
    <details className="panel pad channelSettings">
      <summary>Recent notifications · {rows.length}</summary>
      <small>Historical events from the latest 50 records. Current positions can differ.</small>
      {rows.map((r) => (
        <p key={r.id}>
          {r.label} · {new Date(r.at).toLocaleString()}
        </p>
      ))}
    </details>
  )
}

function DisableLocal({ wallet }: { wallet: string }) {
  const { history } = usePreferences(wallet)
  const [failed, fail] = useState(false)
  if (!history) return null
  return (
    <>
      <button
        onClick={() => {
          try {
            localStorage.removeItem(key(wallet))
            window.dispatchEvent(new Event(changed))
          } catch {
            fail(true)
          }
        }}
      >
        Turn off recent events and related browser alerts
      </button>
      {failed && <small>Browser storage unavailable.</small>}
    </>
  )
}

export function ChannelSettings({ account }: { account?: string }) {
  const language = useContext(DisplayLanguage)
  const label = (key: keyof typeof preferenceLabels) => preferenceLabels[key][language]
  const t = useDisplayText()
  const provider = useWalletProvider()
  const [check, set] = useState<{ wallet: string; provider: EIP1193Provider; ok: boolean; availability?: Availability }>()
  const [attempt, retry] = useState(0)
  const result = check && check.wallet === account && check.provider === provider ? check : undefined
  useEffect(() => {
    if (!allowed || !account || !provider) return
    const c = new AbortController()
    available(c.signal)
      .then(availability => {
        if (!c.signal.aborted) set({wallet: account, provider, ok: true, availability})
      })
      .catch(() => { if (!c.signal.aborted) set({wallet: account, provider, ok: false}) })
    return () => c.abort()
  }, [account, provider, attempt])
  return (
    <div className="channelSettings">
      <strong>
        {t('Notification settings')}
        <Help topic="settings/channels" />
      </strong>
      <small>{network.name} · {label('Wallet actions and account changes stay visible in Alerts.')}</small>
      {allowed && result?.ok && account && provider ? (
        <Controls availability={result.availability ?? 'absent'} key={account} wallet={account as Address} provider={provider} />
      ) : (
        <>
          <small role="status">
            {!allowed ? label('Notification setup is off for this site or network.')
              : !account || !provider ? label('Notification settings require a connected wallet.')
              : !result ? label('Checking the alert service…')
              : label('Setup unavailable. The alert service check failed.')}
            {' '}{label('Existing subscriptions are unchanged.')}
          </small>
          {allowed && result && !result.ok && account && provider &&
            <button type="button" onClick={() => {set(undefined); retry(n => n + 1)}}>{label('Retry service check')}</button>}
          {account && <DisableLocal wallet={account} />}
        </>
      )}
      <details className="channelPrivacy">
        <summary>{label('Coverage and privacy')}</summary>
        <p>{label('Telegram can send payment reminders, health warnings and some account changes with this tab closed. The service links your chat to a wallet and network.')}</p>
        <p>{label('Anyone who sees your personal phrase or optional marker in a private chat can copy them. Neither proves who sent the message.')}</p>
      </details>
    </div>
  )
}

const markerIds = ALERT_MARKERS.map((m) => m.id)

function Controls({ wallet, provider, availability }: { availability: Availability; wallet: Address; provider: EIP1193Provider }) {
  const { history, browser } = usePreferences(wallet)
  const [busy, wait] = useState(false)
  const [phrase, edit] = useState('')
  const [marker, pick] = useState(ALERT_MARKER_NONE)
  const [result, show] = useState<ReturnType<typeof answer>>()
  useEffect(() => {
    if (!result?.link) return
    const timeout = window.setTimeout(() => {
      show(current => current === result ? {text: 'Telegram link expired. Check status to confirm the connection.'} : current)
    }, 10 * 60 * 1000)
    return () => window.clearTimeout(timeout)
  }, [result])
  const [controller] = useState(() => new AbortController())
  useEffect(() => () => controller.abort(), [controller])
  const signal = controller.signal
  async function save(value: 'history' | 'both' | 'off') {
    wait(true)
    try {
      if (value === 'both' && (await Notification.requestPermission()) !== 'granted') throw Error()
      signal.throwIfAborted()
      localStorage.removeItem(key(wallet) + ':last')
      localStorage.setItem(key(wallet), value)
      window.dispatchEvent(new Event(changed))
      show({ text: 'Device settings saved.' })
    } catch {
      show({ text: 'Device setting unavailable. Check browser permissions and storage.' })
    } finally {
      wait(false)
    }
  }
  async function send(action: Action) {
    wait(true)
    show(undefined)
    try {
      await available(signal)
      const session = clients(provider, wallet)
      await session.guard()
      signal.throwIfAborted()
      const requestKey = newRequestKey()
      const issuedAt = Math.floor(Date.now() / 1000)
      const hash = requestKeyHash(requestKey)
      const build = {
        link: buildTelegramLinkMessage,
        unlink: buildTelegramUnlinkMessage,
        test: buildTelegramTestMessage,
        status: buildTelegramStatusMessage,
        clear: buildAlertPhraseClearMessage,
      }
      const message =
        action === 'set'
          ? buildAlertPhraseMessage(wallet, networkId, alertPhraseFingerprint(requestKey, phrase, marker), issuedAt, hash)
          : build[action](wallet, networkId, issuedAt, hash)
      const signature = await session.wallet.signMessage({ message })
      await session.guard()
      signal.throwIfAborted()
      const res = await fetch(agent + paths[action], {
        ...options,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        body: JSON.stringify({
          wallet,
          chain_id: networkId,
          issuedAt,
          signature,
          requestKey,
          ...(action === 'set' ? { phrase, marker } : {}),
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        if (data.error === 'test-alert-cooldown') return show({ text: 'Test alerts are temporarily limited.' })
        if (data.error === 'protection-unknown')
          return show({ text: 'Account restrictions could not be checked. Removal is unconfirmed.' })
        if (data.error === 'no-private-chat' || data.error === 'not-linked')
          return show({ text: 'No eligible linked chat.' })
        throw Error()
      }
      show(answer(action, networkId, data))
    } catch {
      show({ text: 'Request cancelled or result unavailable. The service may have received it.' })
    } finally {
      edit('')
      pick(ALERT_MARKER_NONE)
      wait(false)
    }
  }
  return (
    <>
      <fieldset disabled={busy}>
        <legend>On this device</legend>
        <label>
          <input type="checkbox" checked={history} onChange={() => save(history ? 'off' : 'history')} />
          Show recent loan, health and account events in Alerts
        </label>
        <label>
          <input
            type="checkbox"
            disabled={!history}
            checked={browser}
            onChange={() => save(browser ? 'history' : 'both')}
          />
          Browser alerts for new events while this tab is visible
        </label>
        <small>Separate from wallet action reminders. Browser support and permission required.</small>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>Telegram</legend>
        <small>
          Each request uses a wallet signature, including status checks. No funds move. Linking can replace a previous
          chat.
        </small>
        <div>
          <button onClick={() => send('status')}>Check status</button>
          <button onClick={() => send('link')}>Link chat</button>
          <button onClick={() => send('test')}>Send test</button>
        </div>
        <details>
          <summary>Private phrase and removal</summary>
          <p>
            Changing the phrase or unlinking affects all networks for a key-signed wallet and this network for a
            contract wallet. Removal can be delayed.
          </p>
          <label>
            Personal phrase · 3–32 characters
            <input autoComplete="off" spellCheck={false} value={phrase} onChange={(e) => edit(e.target.value)} />
          </label>
          <small>No secrets, links or wallet credentials. The phrase goes to the alert service.</small>
          <label>
            Marker beside the phrase · optional
            <select value={marker} onChange={(e) => pick(markerChoice(e.target.value, markerIds))}>
              <option value={ALERT_MARKER_NONE}>None</option>
              {ALERT_MARKERS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.emoji} {m.name}
                </option>
              ))}
            </select>
          </label>
          <small>
            A recognition cue only, never proof of the sender. Setting the phrase sets the marker too. The service never
            shows which marker is set.
          </small>
          {phrase && alertPhraseProblem(phrase) && <p>Use plain text with single spaces and no links.</p>}
          <div>
            <button disabled={!!alertPhraseProblem(phrase)} onClick={() => send('set')}>
              Set phrase
            </button>
            <button onClick={() => send('clear')}>Clear phrase</button>
            <button onClick={() => send('unlink')}>Unlink chat</button>
          </div>
        </details>
      </fieldset>
      <span role="status">{busy ? 'Waiting for confirmation…' : result?.text}</span>
      {!busy && result?.link && (
        <a target="_blank" rel="noopener noreferrer" href={result.link}>
          Open Telegram
        </a>
      )}
      <AlertPreferences wallet={wallet} provider={provider} availability={availability}
        busy={busy} wait={wait} signal={signal} />
    </>
  )
}
