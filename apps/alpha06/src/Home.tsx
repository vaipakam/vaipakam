import { useDisplayText } from './displayContext.ts'
import { indexed } from './indexAgreement.ts'
import { Identity } from './ui.tsx'
import { Help } from './help/Guide.tsx'
import { limited } from './discovery.ts'
import { network } from './chains.ts'
import { ArrowUpRight, ArrowDownLeft, KeyRound, ArrowRight, Bell } from 'lucide-react'
import { type Feed, pairs, pct } from './model.ts'

export function Home({ feed, connected, t }: { t: (key: string) => string; feed?: Feed; connected: boolean }) {
  return (
    <>
      <div className="between">
        <span className="eyebrow">VAIPAKAM · {t('Test networks')}</span>
        {connected && (
          <a href="#/activity/alerts">
            <Bell /> {t('Needs attention')} <ArrowRight />
          </a>
        )}
      </div>
      <h1 className="homeHeading">{t('What would you like to do?')}<Help topic="start/overview"/></h1>
      <section className="choices">
        {(
          [
            ['Lend', 'Offer tokens at a fixed annual rate.', 'markets/lend', ArrowUpRight],
            ['Borrow', 'Use collateral to borrow tokens.', 'markets/borrow', ArrowDownLeft],
            ['Rent', 'Explore NFT usage rights.', 'markets/rent', KeyRound],
          ] as const
        ).map(([name, hint, path, Icon]) => (
          <a className="panel choice" key={t(name)} href={'#/' + path}>
            <Icon />
            <div>
              <h2>{t(name)}</h2>
              <span>{t(hint)}</span>
            </div>
            <ArrowRight />
          </a>
        ))}
      </section>
      <div className="between section">
        <h2>{t('Explore markets')}<Help topic="markets/explore"/></h2>
        <a href="#/markets">{t('All markets')} →</a>
      </div>
      <section className="panel featuredMarkets">
        {feed?.orders.length ? (
          pairs
            .map((pair) => ({ pair, rows: feed.orders.filter((o) => o.pair === pair.id) }))
            .filter((x) => x.rows.length)
            .sort((a, b) => b.rows.length - a.rows.length)
            .slice(0, 4)
            .map(({ pair, rows }) => {
              const supply = rows.filter((o) => o.lender)
              return (
                <a className="between feature" key={pair.id} href={'#/markets/' + pair.id}>
                  <Identity pair={pair} />
                  <small>{t('Open orders')} · {rows.length}</small>
                  <span className="postedRate">
                    {supply.length
                      ? t('Lowest offer') + ' · ' + pct(Math.min(...supply.map((o) => o.rate))) + ' APR'
                      : t('Borrow requests only')}
                  </span>
                  <ArrowRight />
                </a>
              )
            })
        ) : (
          <p role="status">{t(feed ? 'No open orders' : 'Waiting for market data')}</p>
        )}
        <footer><Badge id={network.id} /><small>{t('Indicative posted rates. Availability can change before signing.')}</small></footer>
      </section>
    </>
  )
}

import { useEffect, useState } from 'react'
import { indexer } from './network.ts'
import { chains, type Network } from './chains.ts'
import { Badge, type Books } from './Networks.tsx'
import { amounts, counters } from './overview.ts'
import { exact } from './model.ts'
export function Overview({ books, title }: { books: Books; title: string }) {
  const t = useDisplayText()
  const [stats, set] = useState<Partial<Record<Network, ReturnType<typeof counters> | null>>>({})
  useEffect(() => {
    const controller = new AbortController()
    function refresh() {
      if (document.hidden) return
      void limited(chains, controller.signal, async ({ id }) => {
        const save = (value: ReturnType<typeof counters> | null) => {
          if (!controller.signal.aborted) set((s) => ({ ...s, [id]: value }))
        }
        await indexed(id, indexer + '/loans/stats?chainId=' + id, {
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        })
          .then(async (response) => {
            if (!response.ok) throw Error()
            save(counters(await response.json(), id))
          })
          .catch(() => save(null))
      })
    }
    refresh()
    const timer = setInterval(refresh, 60000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [])
  return (
    <>
      <div className="between section">
        <h2>{title}</h2>
        <a href="#/activity">{t('View activity')} →</a>
      </div>
      <p>Test networks only. Counts reflect indexed records. Expand a network for its latest figures.</p>
      <section className="panel pad overview">
        {chains.map(({ id }) => {
          const row = stats[id],
            feed = books.find((b) => b.id === id)?.feed
          return (
            <details className="netRow" key={id}>
              <summary>
                <Badge id={id} />
                {row
                  ? row.erc20ActiveLoans +
                    ' active loans · ' +
                    row.nftRentalsActive +
                    ' active rentals · ' +
                    row.total +
                    ' total records'
                  : row === null
                    ? t('Counts unavailable')
                    : 'Loading counts…'}
              </summary>
              {row && (
                <p>
                  {row.settled} settled · {row.defaulted} currently marked defaulted ·{' '}
                  {row.indexer?.updatedAt
                    ? 'Last scan ' + new Date(row.indexer.updatedAt * 1000).toLocaleString()
                    : 'Scan time unavailable'}
                </p>
              )}
              {feed ? (
                <>
                  <p>
                    Posted token supply excludes Auto-lend and signed offers. Outstanding principal covers active token
                    loans among the latest 200 loans. Fetched {new Date(feed.time).toLocaleTimeString()}.
                  </p>
                  {amounts(id, feed).map((x) => (
                    <p key={x.name}>
                      <b>{x.name}</b> · {exact(x.offered)} posted · {exact(x.principal)} outstanding in sample
                    </p>
                  ))}
                </>
              ) : (
                <p>Market amounts unavailable.</p>
              )}
            </details>
          )
        })}
      </section>
    </>
  )
}
