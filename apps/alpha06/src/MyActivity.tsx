import { useEffect, useState } from 'react'
import { ArrowUpRight, History } from 'lucide-react'
import { transactions, personalEvents, type WalletPage } from './activity.ts'
import { explorer } from './protocol.ts'
import { Pages } from './ui.tsx'
import { short } from './model.ts'

export function MyActivity({ account }: { account: string }) {
  const [cursor, go] = useState(''),
    [retry, reload] = useState(0)
  const [entries, set] = useState<ReturnType<typeof personalEvents>>([])
  const [next, more] = useState<string | null>(null),
    [complete, coverage] = useState(true),
    [state, status] = useState('loading')
  useEffect(() => {
    const controller = new AbortController()
    const load = async () => {
      const url = new URL('https://indexer.vaipakam.com/activity')
      url.search = new URLSearchParams({
        wallet: account,
        chainId: '84532',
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
    status('loading')
    load().catch(() => {
      if (!controller.signal.aborted) status('error')
    })
    return () => controller.abort()
  }, [account, cursor, retry])
  return (
    <>
      <p>
        Orders, loans and payments linked to {short(account)}. This includes actions by other parties on your loans.
        Indexing can lag.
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
        {!complete && <p className="alertNote">The indexer reports incomplete wallet coverage.</p>}
        <Pages
          key={retry}
          rows={transactions(entries)}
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
            {!entries.length && <p className="alertNote">No supported events found in this range.</p>}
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
