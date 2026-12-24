import { useDisplayText } from './displayContext.ts'
import {utcStamp} from './datedOrder.ts'
import { DateSources } from './DateSources.tsx'
import { indexed } from './indexAgreement.ts'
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
import { directGap, displayLevels, ladder, type PickRate, type Floor as Level } from './orderBook.ts'
import type { Trade } from './protocol.ts'

import type { MarketIntent, TermSnapshot } from './termComparison.ts'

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
        const response = await indexed(networkId, indexer + '/market/lend-book?' + query, {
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
  date,
  lend,
  snapshot,
  setDate,
  budget,
  pair,
  rows,
  days,
  account,
  review,
  viewer,
  pick,
}: {
  date: string
  lend: boolean
  snapshot: TermSnapshot
  setDate: (date: string) => void
  budget: MarketIntent
  pair: Pair
  rows: Quote[]
  days: number
  account?: Address
  review: (t: Trade) => void
  viewer?: Address
  pick: (x: PickRate) => void
}) {
  const [choosing, choose] = useState(false)
  const text = useDisplayText()
  const [view, setView] = useState('Both')
  const [step, group] = useState(1)
  const { enabled, result } = useCapacity(pair, days, account)
  if (Number.isNaN(days)) return <p className="empty">Choose a date in the next 365 days.</p>
  const now = Date.now()
  const auto =
    enabled === true && result && result.termDays === days && Math.abs(result.judgedAt - now / 1000) <= 120
      ? result
      : undefined
  const within = auto?.levels.filter((l) => l.rateBps <= budget.apr).reduce((sum, l) => sum + BigInt(l.amount), 0n)
  const owner = viewer ?? account
  const own = owner ? rows.filter(o => o.pair === pair.id && o.owner.toLowerCase() === owner.toLowerCase() &&
    (!o.expiry || o.expiry > now / 1000) && o.open > 0n) : []
  const side = (requests: boolean) =>
    depth(rows, pair.id, requests, days, now / 1000, owner).flatMap(l => l.orders)
  const offers = side(false)
  const requests = side(true)
  const gap = directGap(offers, requests)
  const autoTotal = auto ? BigInt(auto.total) : 0n
  const common = { pair, step, pick, review, days, now }
  return (
    <>
      <div className="between bookTop">
        <strong>{days ? days + ' days · if funded today' : text('All terms')}<Help topic="markets/order-book"/></strong>
        <button type="button" className="aprTrigger" aria-haspopup="dialog" onClick={() => choose(true)}>
          <Layers3 aria-hidden /> {text('Group APR')} <strong>{pct(step)}</strong>
          <ChevronDown aria-hidden />
        </button>
        {choosing && (
          <Dialog topic="markets/order-book" title={text('Group APR')} close={() => choose(false)}>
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
      {budget.mode !== 'auto' && <DateSources lend={lend} snapshot={snapshot} setDate={setDate} intent={budget} bookDays={days} pair={pair} date={date} account={account} viewer={viewer}
        auto={auto ? autoTotal : undefined}/>}
      <div className="bookViews" role="group" aria-label="Order book sides">
        {['Both', 'Lend offers', 'Borrow requests'].map(label =>
          <button key={label} aria-pressed={view === label} onClick={() => setView(label)}>{text(label)}</button>
        )}
      </div>
      <div className="bookLine bookHeader">
        <span>APR</span><span>Direct</span><span>Auto est.</span><span>Direct total</span>
      </div>
      {view !== 'Borrow requests' &&
        <BookSide {...common} key={'offers'+step} orders={offers} giving={false} floors={auto?.levels ?? []}/>}
      {view === 'Both' && (
        <div className="rateGap">
          {gap && <b className="askRate">{pct(gap.ask)}</b>}
          <span>{!gap ? 'Rate gap unavailable' : gap.difference < 0 ? 'Rates overlap' :
            'Rate gap · ' + (gap.difference / 100).toFixed(2) + ' pp'}<Help topic="markets/rate-gap"/></span>
          {gap && <b className="bidRate">{pct(gap.bid)}</b>}
        </div>
      )}
      {view !== 'Lend offers' &&
        <BookSide {...common} key={'requests'+step} orders={requests} giving floors={[]}/>}
      {view !== 'Borrow requests' && (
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
                Each lending balance is counted once. Estimates include your own rules. Rates can rise. Posting locks collateral. A
                posted request needs matching. Check Find matches separately for instant access.
              </small>
            </>
          )}
        </div>
      )}
      {own.length > 0 && (
        <details className="myDepth">
          <summary>Your open orders · {own.length} · all terms</summary>
          <Pages rows={own} render={slice => slice.map(o =>
            <div className="leg" key={o.id}>#{o.id} · {o.lender ? 'Lend' : 'Borrow'} · {exact(o.open)} {pair.coin} · {pct(o.rate)} APR · {o.days}d</div>
          )}/>
        </details>
      )}
      <p className="note">Each direct take opens a separate loan. Totals exclude Auto-lend, your orders and partially filled orders.</p>
    </>
  )
}

function BookSide({ pair, giving, orders, floors, step, pick, review, days, now }: {
  pair: Pair
  giving: boolean
  orders: Quote[]
  floors: Level[]
  step: number
  pick: (x: PickRate) => void
  review: (t: Trade) => void
  days: number
  now: number
}) {
  const [count, setCount] = useState(12)
  const [expanded, expand] = useState<number>()
  const levels = ladder(orders, floors, giving, step)
  const highest = levels.at(-1)?.cumulative || 1n
  const side = giving ? 'Lend' : 'Borrow'
  const text = useDisplayText()
  const title = text(giving ? 'Borrow requests' : 'Lend offers')
  const more = levels.length > 12 && (
    <button className="moreLevels" onClick={() => setCount(count >= levels.length ? 12 : count + 12)}>
      {count >= levels.length ? 'Show nearest 12' : 'Show more · ' + (levels.length - count) + ' remaining'}
    </button>
  )
  return (
    <section aria-label={title} className={'levels' + (giving ? ' supply' : '')}>
      <div className="between">
        <b>{title}</b>
        <small>{days ? (giving ? 'Up to ' : 'At least ') + days + 'd · ' : ''}{orders.length} direct · {pair.coin}</small>
      </div>
      {!giving && more}
      {!levels.length && <p className="note">No compatible {giving ? 'requests' : 'offers'} to show.</p>}
      {displayLevels(levels, giving, count).map(l => {
        const key = Math.floor(l.low / step)
        const open = expanded === key
        const toggle = () => expand(open ? undefined : key)
        const label = pct(l.low) + (l.high === l.low ? '' : ' – ' + pct(l.high))
        const canCopy = l.low === l.high && l.low > 0 && l.low <= 10000
        return (
          <div key={key} className="level">
            <div className="bookLine">
              <i style={{ width: Number((l.cumulative * 1000n) / highest) / 10 + '%' }}/>
              {canCopy ? (
                <button className="copyRate" aria-label={'Use ' + label + ' to ' + side.toLowerCase()}
                  onClick={() => pick({lend:giving,rate:l.low})}>{label}</button>
              ) : <b>{label}</b>}
              <span title={exact(l.direct)}>{l.direct ? compactBalance(l.direct) : '—'}</span>
              <span className="autoAmount" title={l.auto ? exact(l.auto) : undefined}>{l.auto ? compactBalance(l.auto) : '—'}</span>
              <strong title={exact(l.cumulative)}>{l.cumulative ? compactBalance(l.cumulative) : '—'}</strong>
              <button className="expandLevel" aria-expanded={open} aria-label={title + ' at ' + label} onClick={toggle}>
                <ChevronDown size={15}/>
              </button>
            </div>
            {open && <>
            <Pages
              rows={l.orders}
              size={5}
              render={(orders) =>
                orders.map((o) => (
                  <div className="between leg" key={o.id}>
                    <span>
                      #{o.id} · {exact(o.direct)} {pair.coin} · {o.days}d
                      <small>
                        {o.dueBy ? 'Due by '+utcStamp(o.dueBy) : 'Due '+utcDate(now, o.days)} · {exact(o.collateral)} {pair.pledge} collateral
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
            </>}
          </div>
        )
      })}
      {giving && more}
    </section>
  )
}
