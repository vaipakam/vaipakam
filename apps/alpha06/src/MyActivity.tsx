import { firstActivityPage, activityBody } from './readRecovery.ts'
import { Recovery } from './Recovery.tsx'
import { indexed } from './indexAgreement.ts'
import { Help } from './help/Guide.tsx'
import {chains, networkId, type Network} from './chains.ts'
import { indexer } from './network.ts'
import { DisplayLanguage } from './displayContext.ts'
import { useContext, useEffect, useState, useSyncExternalStore } from 'react'
import { subscribe, confirmations, receiptRevision, unindexed } from './confirmations.ts'
import { ArrowUpRight, History, CircleCheck } from 'lucide-react'
import { reinvestments, transactions, personalEvents, type WalletPage } from './activity.ts'
import { Badge } from './Networks.tsx'
import { Pages } from './ui.tsx'


export function MyActivity({ account, chain }: { account: string; chain: Network }) {
  const network = chains.find(c => c.id === chain)!
  const explorer = network.blockExplorers.default.url
  const recent = useSyncExternalStore(subscribe, () => confirmations(account))
  const [cursor, go] = useState(''),
    [retry, reload] = useState(0)
  // Refresh only the first page. Re-fetching a cursor would append it twice.
  const revision = !cursor && chain === networkId ? receiptRevision(recent) : ''
  const [entries, set] = useState<ReturnType<typeof personalEvents>>([])
  const [next, more] = useState<string | null>(null),
    [complete, coverage] = useState(true),
    [state, status] = useState('loading')
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    let busy = false
    let first = !cursor
    const load = async () => {
      const url = new URL(indexer + '/activity')
      url.search = new URLSearchParams({
        wallet: account,
        chainId: String(chain),
        limit: '200',
        ...(cursor ? { before: cursor } : {}),
      }).toString()
      const read = () => indexed(chain, url, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        cache: 'no-store',
      })
      const initial = first
      first = false
      const page: WalletPage = initial
        ? await firstActivityPage(read, controller.signal)
        : await activityBody(await read())
      const rows = personalEvents(page, account, chain)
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
  }, [account, chain, cursor, retry, revision])
  const [query, search] = useState('')
  const [reserves, filter] = useState(false)
  const returns = reinvestments(entries, account, chain)
  const matching = (value:string) => value.toLowerCase().includes(query.trim().toLowerCase())
  const language = useContext(DisplayLanguage)
  const rows = transactions(entries, language).filter(row=>matching([row.hash, ...row.events.flatMap(e=>[e.title,e.subject])].join(" "))).filter(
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
  const receipts = chain === networkId ? unindexed(recent, entries, Date.now()).filter(row=>matching(row.hash+' '+row.title)) : []
  return (
    <>

      {chain === networkId && <Recovery key={account} account={account} />}
      <section className="panel portfolioPanel inbox walletActivity">
        <div className="inboxToolbar">
          <div className="activityHeading">
            <div><strong>Wallet activity</strong><Help topic="settings/activity"/></div>
            <Badge id={chain}/>
          </div>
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
        <div className="listQuery">
          <input type="search" aria-label={'Filter activity on ' + network.name} placeholder="Search loaded activity" title="Search loaded activity by event, number or hash" value={query} onChange={e=>search(e.target.value)}/>
          <button aria-pressed={reserves} onClick={() => filter(!reserves)}>Reserve history</button>
        </div>
        <details className="returns">
          <summary>Reinvestment history · {network.name}</summary>
          <p>Returns to your lending balance in loaded activity. A later match opens a separate loan. Load older activity for earlier records.</p>
          {state === 'ready' && !returns.length && <p>No confirmed returns in the loaded records.</p>}
          {returns.map(row => <div key={row.key} className="between">
            <div><strong>{row.subject} · {row.kind === 'IntentLoanRolled' ? 'After closure' : 'Held payment'}</strong>
              <p>{new Date(row.at*1000).toLocaleString()} · {row.amount ?? 'Amount unavailable'}</p></div>
            <a target="_blank" rel="noreferrer" href={explorer+'/tx/'+row.hash}>Receipt ↗</a>
          </div>)}
        </details>

        {reserves && (
          <p className="reserveHint">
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
                <span>Confirmed on-chain · Block {String(row.block)} · From this tab · Awaiting indexed activity</span>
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
          key={retry + String(reserves) + query}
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
            {!reserves && !query && !receipts.length && !entries.length && (
              <p className="alertNote">No supported events found in this range.</p>
            )}
            {(reserves || query) && !rows.length && (reserves || !receipts.length) &&
              <p className="alertNote">No matching activity in the loaded records. <button onClick={()=>{filter(false);search('')}}>Clear filters</button></p>}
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
