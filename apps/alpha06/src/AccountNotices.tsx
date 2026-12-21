import { useEffect, useState } from 'react'
import { ShieldAlert, RefreshCw } from 'lucide-react'
import { network, networkId } from './chains.ts'
import { accountNotices } from './accountNotices.ts'
import { indexer } from './network.ts'
import { Help } from './help/Guide.tsx'

type Snapshot = ReturnType<typeof accountNotices> & { wallet: string; checked: number }

export function useAccountNotices(wallet: string | undefined, visible: boolean) {
  const [data, set] = useState<Snapshot>()
  const [failed, fail] = useState(false)
  const [revision, retry] = useState(0)
  useEffect(() => {
    fail(false)
    set(old => old?.wallet === wallet ? old : undefined)
    if (!wallet) return
    const controller = new AbortController()
    let timer: number
    let busy = false
    async function read() {
      if (!wallet || document.hidden || busy || controller.signal.aborted) return
      busy = true
      window.clearTimeout(timer)
      try {
        const res = await fetch(indexer + '/notifications/' + wallet.toLowerCase() + '?chainId=' + networkId + '&limit=50', {
          cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        })
        if (!res.ok) throw Error()
        const page = accountNotices(await res.json(), wallet, networkId)
        if (!controller.signal.aborted) {
          set({ ...page, wallet, checked: Date.now() })
          fail(false)
        }
      } catch {
        if (!controller.signal.aborted) fail(true)
      } finally {
        busy = false
        if (!controller.signal.aborted) timer = window.setTimeout(read, visible ? 30000 : 60000)
      }
    }
    void read()
    document.addEventListener('visibilitychange', read)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', read)
    }
  }, [wallet, visible, revision])
  const page = data?.wallet === wallet ? data : undefined
  const recent = page?.rows.some(r => r.at && r.at <= Date.now() && Date.now() - r.at < 86400000)
  return { page, recent, failed, refresh: () => retry(x => x + 1) }
}

export function AccountNotices({ state, review }: {
  state: ReturnType<typeof useAccountNotices>
  review?: () => void
}) {
  const { page, failed, refresh } = state
  const [all, expand] = useState(false)
  return <section className="panel pad accountNotices" aria-label="Account changes">
    <div className="between">
      <h2>Account changes<Help topic="settings/changes"/></h2>
      <button className="icon" aria-label="Refresh account changes" onClick={refresh}><RefreshCw aria-hidden /></button>
    </div>
    <small>{network.name} · Up to 50 latest notifications checked for access changes.
      {page && ' Last fetched ' + new Date(page.checked).toLocaleTimeString() + '.'}</small>
    {failed ? <p role="status">Account updates unavailable.{page && ' Showing the previous snapshot.'}</p>
      : !page ? <p role="status">Checking account changes…</p>
      : !page.rows.length && <p>No account changes in this sample.</p>}
    {page?.rows.slice(0, all ? undefined : 1).map(row => <article key={row.id}>
      <ShieldAlert aria-hidden />
      <div>
        <strong>{row.control ? 'Protected account update' : 'Access settings changed'}</strong>
        <p>{row.detail}</p>
        {row.recovery && <p>A request or cancellation can produce this record. Account controls shows the active address and any pending change.</p>}
        <small>{row.at ? 'Recorded ' + new Date(row.at).toLocaleString() : 'Time unavailable'}
          {row.block && ' · Block ' + row.block}</small>
      </div>
    </article>)}
    {page?.more && <small>Older notifications are outside this sample.</small>}
    <div className="between">
      {review && <button onClick={review}>Account controls</button>}
      {page && page.rows.length > 1 && <button aria-expanded={all} onClick={() => expand(!all)}>
        {all ? 'Show fewer changes' : 'View all ' + page.rows.length + ' changes'}
      </button>}
    </div>
  </section>
}

export function ChannelSettings() {
  return <div className="channelSettings">
    <strong>Telegram alerts<Help topic="settings/channels"/></strong>
    <small>Setup unavailable in Alpha06. Existing subscriptions are unchanged.</small>
    <details>
      <summary>Coverage and privacy</summary>
      <p>Supported alerts include payment reminders, health warnings and some account changes. Coverage differs from the in-app bell.</p>
      <p>The service associates a chat with a wallet on one network. A private chat can use an optional alert phrase. Anyone who sees the phrase can copy it.</p>
    </details>
  </div>
}
