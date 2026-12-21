import {network, networkId} from './chains.ts'
import { indexer } from './network.ts'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { subscribe, confirmations, unindexed } from './confirmations.ts'
import { ArrowUpRight, History, CircleCheck } from 'lucide-react'
import { reinvestments, transactions, personalEvents, type WalletPage } from './activity.ts'
import { explorer } from './protocol.ts'
import { Pages } from './ui.tsx'
import { short } from './model.ts'

export function MyActivity({ account }: { account: string }) {
  const recent = useSyncExternalStore(subscribe, () => confirmations(account))
  const [cursor, go] = useState(''),
    [retry, reload] = useState(0)
  const [entries, set] = useState<ReturnType<typeof personalEvents>>([])
  const [next, more] = useState<string | null>(null),
    [complete, coverage] = useState(true),
    [state, status] = useState('loading')
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    let busy = false
    const load = async () => {
      const url = new URL(indexer + '/activity')
      url.search = new URLSearchParams({
        wallet: account,
        chainId: String(networkId),
        limit: '200',
        ...(cursor ? { before: cursor } : {}),
      }).toString()
      const response = await fetch(url, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        cache: 'no-store',
      })
      if (!response.ok) throw Error()
      const page: WalletPage = await response.json()
      const rows = personalEvents(page, account)
      if (controller.signal.aborted) return
      set((old) => (cursor ? [...old, ...rows] : rows))
      coverage((old) => (!cursor || old) && page.walletComplete === true)
      more(page.nextBefore)
      status('ready')
    }
    function refresh() {
      if (busy) return
      busy = true
      window.clearTimeout(timer)
      load()
        .catch(() => {
          if (!controller.signal.aborted) status('error')
        })
        .finally(() => {
          busy = false
          if (!cursor && !controller.signal.aborted) timer = window.setTimeout(visible, 45000 + Math.random() * 5000)
        })
    }
    function visible() {
      if (!document.hidden && !cursor) refresh()
    }
    status('loading')
    refresh()
    document.addEventListener('visibilitychange', visible)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [account, cursor, retry])
  const [reserves, filter] = useState(false)
  const returns = reinvestments(entries, account)
  const rows = transactions(entries).filter(
    (row) =>
      !reserves ||
      row.events.some((e) =>
        [
          'BorrowingReserveFunded',
          'BorrowingReserveWithdrawn',
          'CollateralTopUpRun',
          'InterestPaidFromReserve',
          'RepaymentLegsFromReserve',
        ].includes(e.kind),
      ),
  )
  const receipts = unindexed(recent, entries, Date.now())
  return (
    <>
      <p>
        Orders, loans and payments linked to {short(account)}. This includes actions by other parties on your loans.
        History can take a few minutes to update.
      </p>
      <section className="panel portfolioPanel inbox">
        <div className="inboxToolbar">
          <strong>Wallet activity</strong>
          <button
            disabled={state === 'loading'}
            onClick={() => {
              go('')
              reload((n) => n + 1)
            }}
          >
            Refresh
          </button>
        </div>
        <details className="returns">
          <summary>Reinvestment history · {network.name}</summary>
          <p>Returns to your lending balance in loaded activity. A later match opens a separate loan. Load older activity for earlier records.</p>
          {!returns.length && <p>No confirmed returns in the loaded records.</p>}
          {returns.map(row => <div key={row.key} className="between">
            <div><strong>{row.subject} · {row.kind === 'IntentLoanRolled' ? 'After closure' : 'Held payment'}</strong>
              <p>{new Date(row.at*1000).toLocaleString()} · {row.amount ?? 'Amount unavailable'}</p></div>
            <a target="_blank" rel="noreferrer" href={explorer+'/tx/'+row.hash}>Receipt ↗</a>
          </div>)}
        </details>
        <button aria-pressed={reserves} onClick={() => filter(!reserves)}>
          Reserve history
        </button>
        {reserves && (
          <p>
            Reserve movements in loaded receipts. Load older activity for earlier additions, releases and automatic
            actions.
          </p>
        )}
        {!reserves &&
          receipts.map((row) => (
            <div className="alertRow" key={row.hash}>
              <CircleCheck className="matched" aria-hidden />
              <div>
                <strong>{row.title}</strong>
                <span>Confirmed on-chain · Block {String(row.block)} · From this tab</span>
              </div>
              <a
                href={explorer + '/tx/' + row.hash}
                target="_blank"
                rel="noreferrer"
                aria-label={'View receipt for ' + row.title}
              >
                Receipt <ArrowUpRight aria-hidden />
              </a>
            </div>
          ))}
        {!complete && <p className="alertNote">The indexer reports incomplete wallet coverage.</p>}
        <Pages
          key={retry + String(reserves)}
          rows={rows}
          size={12}
          render={(rows) =>
            rows.map((row) => (
              <div className="alertRow" key={row.hash}>
                <History aria-hidden />
                <div>
                  <strong>{row.title}</strong>
                  <span>
                    {row.subject} · {new Date(row.at * 1000).toLocaleString()}
                  </span>
                  {row.events.length > 1 && (
                    <details className="txDetails">
                      <summary>{row.events.length} events</summary>
                      {row.events.map((e) => (
                        <span key={e.key}>
                          {e.title} · {e.subject}
                        </span>
                      ))}
                    </details>
                  )}
                </div>
                <a
                  target="_blank"
                  rel="noreferrer"
                  href={explorer + '/tx/' + row.hash}
                  aria-label={'View transaction for ' + row.title + ' · ' + row.subject}
                >
                  Receipt <ArrowUpRight aria-hidden />
                </a>
              </div>
            ))
          }
        />
        {state === 'loading' ? (
          <p role="status" className="alertNote">
            Checking activity…
          </p>
        ) : state === 'error' ? (
          <p role="status" className="alertNote">
            Could not load activity. <button onClick={() => reload((n) => n + 1)}>Retry</button>
          </p>
        ) : (
          <>
            {!receipts.length && !entries.length && (
              <p className="alertNote">No supported events found in this range.</p>
            )}
            {next && (
              <div className="alertNote">
                <button onClick={() => go(next)}>Load older activity</button>{' '}
                <span role="status">{entries.length} events loaded</span>
              </div>
            )}
          </>
        )}
      </section>
    </>
  )
}
