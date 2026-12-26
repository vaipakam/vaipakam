import { indexed } from './indexAgreement.ts'
import { Token } from './ui.tsx'
import { Help } from './help/Guide.tsx'
import {networkId} from './chains.ts'
import { indexer } from './network.ts'
import { useWalletProvider } from './walletContext.ts'
import { useEffect, useState } from 'react'
import type { Address } from 'viem'
import balances from '@vaipakam/contracts/abis/LendingBalanceFacet.json'
import { assets, names, exact } from './model.ts'
import { clients, diamond, explorer, type Holding } from './protocol.ts'
import { interestTotal, earnings, reinvestments, type Statement, type Activity, type Entry } from './earnings.ts'
import { Pages } from './ui.tsx'
import { outstanding } from './planning.ts'

async function history(account: Address, signal: AbortSignal) {
  const get = async (path: string) => {
    const response = await indexed(networkId, indexer + '/' + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    })
    if (!response.ok) throw Error()
    return response.json()
  }
  const to = Math.floor(Date.now() / 1000),
    from = to - 30 * 86400
  const pages: Statement[] = []
  let after = ''
  for (let i = 0; i < 20; i++) {
    const page: Statement = await get('statements/' + account + '?chainId=' + networkId + '&from=' + from + '&to=' + to + after)
    pages.push(page)
    if (!page.nextAfter) break
    after = '&after=' + encodeURIComponent(page.nextAfter)
  }
  const { rows, loans } = earnings(pages, account, from, to)
  let rolls: Entry[] | undefined,
    complete = false
  try {
    const activity: Activity = await get('activity?chainId=' + networkId + '&wallet=' + account + '&limit=200')
    rolls = reinvestments(activity, account, loans)
    complete = activity.walletComplete === true
  } catch {
    /* Interest remains independently useful. */
  }
  return { rows, rolls, complete, block: pages[0].readThroughBlock, marks: pages[0].marks, to }
}
export function Earnings({ account, loans, refresh }: { account: Address; loans?: Holding[]; refresh: string }) {
  const selectedProvider = useWalletProvider()
  const [enabled, enable] = useState(false)
  const [report, show] = useState<Awaited<ReturnType<typeof history>> | null>()
  const [idle, set] = useState<bigint[] | null>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    show(undefined)
    set(undefined)
    if (enabled)
      history(account, signal)
        .then((r) => {
          if (!signal.aborted) show(r)
        })
        .catch(() => {
          if (!signal.aborted) show(null)
        })
    async function read() {
      if (!selectedProvider) throw Error()
      const { client, latest, guard } = clients(selectedProvider, account)
      await guard()
      const blockNumber = (await latest()).number
      const amounts = await Promise.all(
        names.map(
          (coin) =>
            client.readContract({
              address: diamond,
              abi: balances,
              functionName: 'getLendingBalance',
              args: [account, assets[coin]],
              blockNumber,
            }) as Promise<bigint>,
        ),
      )
      await guard()
      if (!signal.aborted) set(amounts)
    }
    read().catch(() => {
      if (!signal.aborted) set(null)
    })
    return () => controller.abort()
  }, [account, refresh, enabled, selectedProvider])
  const entries = [...(report?.rows ?? []), ...(report?.rolls ?? [])].sort((a, b) => b.at - a.at)
  return (
    <section className="section">
      <h2>Lending earnings<Help topic="portfolio/interest"/></h2>
      <p>
        30-day gross interest includes held payments, gross former-holder interest and any bundled late fees, before
        fees and transfer losses. Net former-holder settlements are separate. Interest earned on open loans can include interest already held. The two figures can overlap. A
        dash means unavailable.
      </p>
      <div className="funds">
        {names.map((coin, i) => {
          const active = loans?.filter((l) => !l.borrower && outstanding(l.status) && l.pair.coin === coin)
          const paid = report && interestTotal(report.rows, coin, 'gross')
          const seller = report && interestTotal(report.rows, coin, 'sellerNet')
          const gross = active?.every((l) => l.gross !== undefined)
            ? active.reduce((n, l) => n + l.gross!, 0n)
            : undefined
          const format = (n?: bigint | null) => (n == null ? '—' : n < 0n ? '−' + exact(-n) : exact(n))
          return (
            <div className="panel pad" key={coin}>
              <strong><Token coin={coin}/>{coin}</strong>
              <dl>
                <div>
                  <dt>Gross interest booked</dt>
                  <dd>{report && paid === undefined ? 'Uncertain' : format(paid)}</dd>
                </div>
                <div>
                  <dt>Former holder · net</dt>
                  <dd>{report && seller === undefined ? 'Uncertain' : format(seller)}</dd>
                </div>
                <div>
                  <dt>Interest earned on open loans</dt>
                  <dd>{format(gross)}</dd>
                </div>
                <div>
                  <dt>Unlent balance</dt>
                  <dd>{format(idle?.[i])}</dd>
                </div>
              </dl>
            </div>
          )
        })}
      </div>
      {idle === null && <p>Unlent balances unavailable.</p>}
      {!enabled ? (
        <p>
          <button onClick={() => enable(true)}>Load 30-day history</button> Shares this address with the Vaipakam
          indexer for this portfolio view.
        </p>
      ) : !report ? (
        <p role="status">
          {report === null ? 'Interest history unavailable. Refresh portfolio to retry.' : 'Reading lender statement…'}
        </p>
      ) : (
        <>
          <p>
            Statement through block {report.block} · Requested through {new Date(report.to * 1000).toLocaleString()}.
            Indexing can lag. Reinvestments include returned principal and are shown separately from income.
          </p>
          {report.rows.some((r) => r.uncertain) && (
            <p role="alert">
              Uncertain totals are hidden because the index cannot verify a payment or its allocation between holders.
            </p>
          )}
          <details className="match">
            <summary>Interest and reinvestment history</summary>
            <p>
              {!report.rolls ? 'Reinvestment history unavailable.' : 'Reinvestments from the latest 200 wallet events.'}{' '}
              {report.rolls && !report.complete && 'Wallet history may be incomplete.'}
            </p>
            {report.marks?.map((mark, i) => (
              <p key={i}>{mark.text}</p>
            ))}
            {!entries.length ? (
              <p>No entries in this history.</p>
            ) : (
              <Pages
                size={6}
                rows={entries}
                render={(slice) =>
                  slice.map((r, i) => (
                    <div key={r.hash + i} className="match">
                      <div className="between">
                        <b>
                          {r.kind} · #{r.loan}
                        </b>
                        <span>
                          {r.uncertain
                            ? 'Uncertain allocation'
                            : r.coin
                              ? (r.amount < 0n ? '−' + exact(-r.amount) : exact(r.amount)) + ' ' + r.coin
                              : 'Asset unavailable'}
                        </span>
                      </div>
                      <a href={explorer + '/tx/' + r.hash} target="_blank" rel="noreferrer">
                        {new Date(r.at * 1000).toLocaleString()} ↗
                      </a>
                      {r.note && <p>{r.note}</p>}
                    </div>
                  ))
                }
              />
            )}
          </details>
        </>
      )}
    </section>
  )
}
