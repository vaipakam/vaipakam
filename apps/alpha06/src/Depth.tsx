import { Help } from './help/Guide.tsx'
import {networkId} from './chains.ts'
import { indexer } from './network.ts'
import { useWalletProvider } from './walletContext.ts'
import type { Address } from 'viem'
import { matchingEnabled } from './automatic.ts'
import { useEffect, useState } from 'react'
import { Check, ChevronDown, Layers3 } from 'lucide-react'
import { assets, compactBalance, exact, pct, type Pair, type Quote } from './model.ts'
import { depth, utcDate } from './planning.ts'
import { Dialog, Pages } from './ui.tsx'
import { direct } from './Trade.tsx'
import { ladder, type PickRate, type Floor as Level } from './orderBook.ts'
import type { Trade } from './protocol.ts'

type Budget = { apr: number; amount: bigint }

type Capacity = { termDays: number; total: string; lenders: number; levels: Level[]; judgedAt: number }

function useCapacity(pair: Pair, days: number, account?: Address) {
  const selectedProvider = useWalletProvider()
  const [enabled, setEnabled] = useState<boolean>()
  const [result, show] = useState<Capacity | null>()
  useEffect(() => {
    let controller: AbortController | undefined
    async function read() {
      setEnabled(undefined)
      if (!days || !account || document.hidden) {
        controller?.abort()
        show(undefined)
        return
      }
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      if (account && selectedProvider) {
        matchingEnabled(account, selectedProvider)
          .then((state) => {
            if (!signal.aborted) setEnabled(state)
          })
          .catch(() => {
            /* Leave the switches unknown until the next tick. */
          })
      }
      const query = new URLSearchParams({
        chainId: String(networkId),
        lendingAsset: assets[pair.coin],
        collateralAsset: assets[pair.pledge],
        termDays: String(days),
      })
      try {
        const response = await fetch(indexer + '/market/lend-book?' + query, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        })
        if (!response.ok) throw Error()
        const body = await response.json()
        if (
          body.chainId !== networkId ||
          body.indexBehind !== false ||
          body.termDays !== days ||
          body.lendingAsset !== assets[pair.coin].toLowerCase() ||
          body.collateralAsset !== assets[pair.pledge].toLowerCase() ||
          body.allocation !== 'balance-counted-once-lowest-floor-first' ||
          !Number.isSafeInteger(body.judgedAt) ||
          Math.abs(Date.now() / 1000 - body.judgedAt) > 120 ||
          body.lenders < 0 ||
          !Number.isSafeInteger(body.lenders) ||
          !Array.isArray(body.levels) ||
          body.levels.some(
            (l: Level) =>
              typeof l.amount !== 'string' ||
              l.rateBps < 0 ||
              l.rateBps > 10000 ||
              !Number.isSafeInteger(l.rateBps) ||
              typeof l.atLeast !== 'boolean' ||
              !/^\d+$/.test(l.amount),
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
    window.addEventListener('market-change', read)
    document.addEventListener('visibilitychange', read)
    read()
    return () => {
      clearInterval(timer)
      window.removeEventListener('market-change', read)
      document.removeEventListener('visibilitychange', read)
      controller?.abort()
    }
  }, [pair, days, account, selectedProvider])

  return { enabled, result }
}

export function Depth({
  budget,
  pair,
  rows,
  days,
  account,
  review,
  lend,
  pick,
}: {
  budget: Budget
  pair: Pair
  rows: Quote[]
  days: number
  account?: Address
  review: (t: Trade) => void
  lend: boolean
  pick: (x: PickRate) => void
}) {
  const [choosing, choose] = useState(false)
  const [step, group] = useState(1)
  const { enabled, result } = useCapacity(pair, days, account)
  if (Number.isNaN(days)) return <p className="empty">Choose a date in the next 365 days.</p>
  const now = Date.now()
  const auto =
    enabled === true && result && result.termDays === days && Math.abs(result.judgedAt - now / 1000) <= 120
      ? result
      : undefined
  const within = auto?.levels.filter((l) => l.rateBps <= budget.apr).reduce((sum, l) => sum + BigInt(l.amount), 0n)
  return (
    <>
      <div className="between bookTop">
        <strong>{days ? days + ' days · if funded today' : 'All terms'}</strong><Help topic="markets/order-book"/>
        <button type="button" className="aprTrigger" aria-haspopup="dialog" onClick={() => choose(true)}>
          <Layers3 aria-hidden /> Group APR <strong>{pct(step)}</strong>
          <ChevronDown aria-hidden />
        </button>
        {choosing && (
          <Dialog title="Group APR" close={() => choose(false)}>
            <p>Combine nearby rates in the order book. This only changes how offers are displayed.</p>
            <div className="aprChoices">
              {[1, 10, 25, 50, 100].map((n) => (
                <button
                  type="button"
                  key={n}
                  aria-pressed={step === n}
                  onClick={() => {
                    group(n)
                    choose(false)
                  }}
                >
                  {pct(n)}
                  {step === n && <Check aria-hidden />}
                </button>
              ))}
            </div>
          </Dialog>
        )}
      </div>
      {[lend, !lend].map((giving) => {
        const orders = depth(rows, pair.id, giving, days, now / 1000, account).flatMap((l) => l.orders)
        const levels = ladder(orders, auto?.levels ?? [], giving, step)
        const highest = levels.at(-1)?.cumulative || 1n
        const side = giving ? 'Lend' : 'Borrow'
        const autoTotal = auto ? BigInt(auto.total) : 0n
        return (
          <section className={'levels' + (giving ? ' supply' : '')} key={String(giving)}>
            <div className="between">
              <b>{giving ? 'Borrow requests' : 'Lend offers'}</b>
              <small>
                {days ? (giving ? 'Up to ' : 'At least ') + days + 'd · ' : ''}
                {orders.length} direct · {pair.coin}
              </small>
            </div>
            {levels.length === 0 ? (
              <p className="note">No compatible {giving ? 'requests' : 'offers'} to show.</p>
            ) : (
              <>
                <div className={'bookLine bookHeader' + (giving ? ' requests' : '')}>
                  <span>APR</span>
                  <span>Direct</span>
                  {!giving && <span>Auto est.</span>}
                  <span>Direct total</span>
                </div>
                <Pages
                  key={[giving, days, step].join('/')}
                  rows={levels}
                  size={8}
                  render={(slice) =>
                    slice.map((l) => (
                      <details key={Math.floor(l.low / step)} className="level">
                        <summary className={'bookLine' + (giving ? ' requests' : '')}>
                          <i style={{ width: Number((l.cumulative * 1000n) / highest) / 10 + '%' }} />
                          <b>
                            {pct(l.low)}
                            {l.high !== l.low ? ' – ' + pct(l.high) : ''}
                          </b>
                          <span title={exact(l.direct)}>{l.direct ? compactBalance(l.direct) : '—'}</span>
                          {!giving && (
                            <span className="autoAmount" title={exact(l.auto)}>
                              {l.auto ? compactBalance(l.auto) : '—'}
                            </span>
                          )}
                          <strong>{l.cumulative ? compactBalance(l.cumulative) : '—'}</strong>
                          <ChevronDown size={15} />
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
                                  {o.direct < o.open && (
                                    <small>
                                      Direct take closes this request. Matching can fund up to {exact(o.open)}{' '}
                                      {pair.coin}.
                                    </small>
                                  )}
                                </span>
                                <div className="row">
                                  <button
                                    disabled={!o.rate || o.rate > 10000}
                                    title="Use this APR in a new order"
                                    onClick={() => pick({ lend: giving, rate: o.rate })}
                                  >
                                    {pct(o.rate)} ↗
                                  </button>
                                  <button onClick={() => review(direct(pair, o))}>{side}</button>
                                </div>
                              </div>
                            ))
                          }
                        />
                        {l.floors.map((f) => (
                          <div className="between leg" key={f.rateBps + String(f.atLeast)}>
                            <span>
                              Auto-lend · {exact(BigInt(f.amount))} {pair.coin}
                              <small>
                                {pct(f.rateBps)} minimum{f.atLeast ? ' · Linked rate can rise' : ''} · Estimated
                              </small>
                            </span>
                            <button disabled={!f.rateBps} onClick={() => pick({ lend: false, rate: f.rateBps })}>
                              Use {pct(f.rateBps)}
                            </button>
                          </div>
                        ))}
                      </details>
                    ))
                  }
                />
              </>
            )}
            {!giving && (
              <div className="capacityNote" role="status">
                {!days ? (
                  'Choose a date to include Auto-lend estimates.'
                ) : enabled === false ? (
                  'Auto-lend matching paused or disabled.'
                ) : enabled !== true ? (
                  account ? (
                    'Checking matching status. Estimates hidden until verified.'
                  ) : (
                    'Connect to verify Auto-lend availability.'
                  )
                ) : !auto ? (
                  result === undefined ? (
                    'Checking lending balances…'
                  ) : (
                    'Fresh Auto-lend data unavailable.'
                  )
                ) : (
                  <>
                    <b>
                      Auto-lend · {compactBalance(autoTotal)} {pair.coin} estimated for {days}d
                    </b>
                    {budget.apr > 0 && within !== undefined && (
                      <p>
                        {compactBalance(within)} {pair.coin} at floors up to {pct(budget.apr)}.{' '}
                        {budget.amount > within ? 'Below your requested amount.' : ''}
                      </p>
                    )}
                    <small>
                      Shared funds counted once here, including your rules. Rates can rise. Posting locks collateral. A
                      posted request needs matching. Check Find matches separately for instant access.
                    </small>
                  </>
                )}
              </div>
            )}
          </section>
        )
      })}
      <p className="note">
        Direct totals add individual takes in the displayed rate order. Each opens a separate loan on its own terms. Your orders
        and partially filled orders are excluded. Expand a row to review or copy an APR.
      </p>
    </>
  )
}
