import type { Address } from 'viem'
import { matchingEnabled } from './automatic.ts'
import { useEffect, useState } from 'react'
import { ChevronDown, Repeat2 } from 'lucide-react'
import { assets, compactBalance, exact, pct, type Pair, type Quote } from './model.ts'
import { depth, utcDate } from './planning.ts'
import { Pages } from './ui.tsx'
import { direct } from './Trade.tsx'
import type { Trade } from './protocol.ts'

type Budget = { apr: number; amount: bigint }
type Level = { rateBps: number; atLeast: boolean; amount: string }
type Capacity = { total: string; lenders: number; levels: Level[]; judgedAt: number }

function AutoDepth({ pair, days, account, budget }: { budget: Budget; pair: Pair; days: number; account?: Address }) {
  const [enabled, setEnabled] = useState<boolean>()
  const [result, show] = useState<Capacity | null>()
  useEffect(() => {
    let controller: AbortController | undefined
    async function read() {
      setEnabled(undefined)
      if (document.hidden) {
        controller?.abort()
        show(undefined)
        return
      }
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      if (account && window.ethereum) {
        matchingEnabled(account, window.ethereum)
          .then((state) => {
            if (!signal.aborted) setEnabled(state)
          })
          .catch(() => {
            /* Leave the switches unknown until the next tick. */
          })
      }
      const query = new URLSearchParams({
        chainId: '84532',
        lendingAsset: assets[pair.coin],
        collateralAsset: assets[pair.pledge],
        termDays: String(days),
      })
      try {
        const response = await fetch('https://indexer.vaipakam.com/market/lend-book?' + query, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        })
        if (!response.ok) throw Error()
        const body = await response.json()
        if (
          body.chainId !== 84532 ||
          body.indexBehind !== false ||
          body.termDays !== days ||
          body.lendingAsset !== assets[pair.coin].toLowerCase() ||
          body.collateralAsset !== assets[pair.pledge].toLowerCase() ||
          body.allocation !== 'balance-counted-once-lowest-floor-first' ||
          !Number.isSafeInteger(body.judgedAt) ||
          Math.abs(Date.now() / 1000 - body.judgedAt) > 120 ||
          !Number.isSafeInteger(body.lenders) ||
          !Array.isArray(body.levels) ||
          body.levels.some(
            (l: Level) => !Number.isSafeInteger(l.rateBps) || typeof l.atLeast !== 'boolean' || !/^\d+$/.test(l.amount),
          ) ||
          body.levels.reduce((n: bigint, l: Level) => n + BigInt(l.amount), 0n).toString() !== body.total
        )
          throw Error()
        if (!signal.aborted) show(body)
      } catch {
        if (!signal.aborted) show(null)
      }
    }
    const timer = setInterval(read, 60000)
    document.addEventListener('visibilitychange', read)
    read()
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
      controller?.abort()
    }
  }, [pair, days, account])
  const within = result?.levels.filter((l) => l.rateBps <= budget.apr).reduce((sum, l) => sum + BigInt(l.amount), 0n)
  return (
    <section className="autoDepth">
      <div className="between">
        <b>
          <Repeat2 /> Auto-lend · {days} {days === 1 ? 'day' : 'days'}
        </b>
        {enabled === true && result && (
          <b>
            {compactBalance(BigInt(result.total))} {pair.coin}
          </b>
        )}
      </div>
      <p role="status">
        {enabled === false
          ? 'Auto-lend matching is paused or disabled. These funds cannot fill a request now.'
          : enabled === true
            ? 'Matching enabled. A posted request locks collateral and may go unfilled.'
            : 'Matching status unknown. ' +
              (account ? 'Check your Base Sepolia connection.' : 'Connect a wallet to check.') +
              ' Posting locks collateral.'}
      </p>
      {enabled === true && budget.apr > 0 && within !== undefined && (
        <p className="match">
          {compactBalance(within)} {pair.coin} across rate floors at or below {pct(budget.apr)}.
          {within === 0n
            ? ' No listed floor fits your rate.'
            : budget.amount > within
              ? ' Your amount exceeds this indexed total.'
              : ' One lender must cover the full request.'}{' '}
          Linked rates may rise.
        </p>
      )}
      {enabled === false ? null : !result ? (
        <small>{result === null ? 'Fresh Auto-lend data unavailable.' : 'Checking shared balances…'}</small>
      ) : !result.levels.length ? (
        <small>No indexed funding for this term.</small>
      ) : (
        <>
          <Pages
            rows={result.levels}
            size={4}
            render={(rows) =>
              rows.map((l) => (
                <div className="between" key={l.rateBps + String(l.atLeast)}>
                  <span>
                    {pct(l.rateBps)} {l.atLeast ? 'or higher · linked' : 'minimum APR'}
                  </span>
                  <span>
                    {compactBalance(BigInt(l.amount))} {pair.coin}
                  </span>
                </div>
              ))
            }
          />
          <small>
            {result.lenders} {result.lenders === 1 ? 'lender' : 'lenders'} · Each shared balance counted once here.
            Includes your own rules. Funding can be used elsewhere. Price checks, collateral, minimums and other rules
            apply.
          </small>
        </>
      )}
    </section>
  )
}

export function Depth({
  budget,
  pair,
  rows,
  days,
  account,
  review,
  lend,
}: {
  budget: Budget
  pair: Pair
  rows: Quote[]
  days: number
  account?: Address
  review: (t: Trade) => void
  lend: boolean
}) {
  if (Number.isNaN(days)) return <p className="empty">Choose a date in the next 365 days.</p>
  const now = Date.now()
  return (
    <>
      <p className="note">
        Compare full orders with partial repayment and interest for time borrowed.
        {days ? ' Dates assume funding today (UTC).' : ' Select a date to narrow both sides.'}
      </p>
      {!lend && !days && <p className="note">Choose a borrowing date to see shared Auto-lend funds.</p>}
      {!lend && days > 0 && (
        <AutoDepth budget={budget} key={[pair.id, days, account].join('/')} account={account} pair={pair} days={days} />
      )}
      {[lend, !lend].map((giving) => {
        const levels = depth(rows, pair.id, giving, days, now / 1000, account)
        const highest = levels.reduce((m, l) => (l.total > m ? l.total : m), 1n)
        return (
          <section key={String(giving)} className={'levels ' + (giving ? 'supply' : '')}>
            <div className="between">
              <b>{giving ? 'Lend to borrowers' : 'Borrow from lenders'}</b>
              <small>{days ? (giving ? 'Up to ' : 'At least ') + days + 'd' : 'All terms'}</small>
            </div>
            {!levels.length ? (
              <p className="note">No matching posted orders.</p>
            ) : (
              <Pages
                key={String(days)}
                rows={levels}
                size={6}
                render={(slice) =>
                  slice.map((l) => (
                    <details key={l.rate} className="level">
                      <summary>
                        <i style={{ width: Number((l.total * 100n) / highest) + '%' }} />
                        <b>{pct(l.rate)} APR</b>
                        <span>
                          {l.orders.length} {l.orders.length === 1 ? 'order' : 'orders'}
                        </span>
                        <strong>
                          {compactBalance(l.total)} {pair.coin}
                        </strong>
                        <ChevronDown />
                      </summary>
                      <Pages
                        rows={l.orders}
                        size={5}
                        render={(orders) =>
                          orders.map((o) => (
                            <div className="between leg" key={o.id}>
                              <span>
                                #{o.id} · {exact(o.direct)} {pair.coin} · {o.days}d
                                <small>
                                  Due {utcDate(now, o.days)} · {exact(o.collateral)} {pair.pledge} collateral
                                </small>
                              </span>
                              <button onClick={() => review(direct(pair, o))}>{giving ? 'Lend' : 'Borrow'}</button>
                            </div>
                          ))
                        }
                      />
                    </details>
                  ))
                }
              />
            )}
          </section>
        )
      })}
      <p className="note">
        Each order makes a separate loan. Expand a rate to review one order. Your own orders are excluded.
      </p>
    </>
  )
}
