import { termSnapshot, type MarketIntent } from './termComparison.ts'
import { useContext } from 'react'
import { amountFilter, initialLimits, type HomeSearch } from './orderLimits.ts'
import { limitText } from './limitText.ts'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import {useOrderClock} from './useOrderClock.ts'
import {currentOrders, utcStamp} from './datedOrder.ts'
import './marketFilters.css'
import { assetMatch, marketMatches, persistMarketPreference, readMarketPreference, recordMarket } from './marketPreferences.ts'
import { names } from './model.ts'
import { WalletAction } from './walletContext.ts'
import { recentLoans } from './discovery.ts'
import { Help } from './help/Guide.tsx'
import { TokenChecks } from './TokenChecks.tsx'
import { Badge, marketLink, useNetworks, type Books } from './Networks.tsx'
import { chains,tokens } from './chains.ts'
import { networkId, network } from './chains.ts'
import type { Renewal } from './planning.ts'
import { useWalletProvider } from './walletContext.ts'
import type { PickRate } from './orderBook.ts'
import { confirmations, subscribe } from './confirmations.ts'
import { mergeMarket } from './marketChanges.ts'
import { useEffect, useRef, useSyncExternalStore, useState } from 'react'
import {
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChartNoAxesCombined,
  ChevronRight,
  Clock3,
  Layers3,
  Search,
  Star,
} from 'lucide-react'
import {
  type Feed,
  type Pair,
  type Loan,
  type Quote,
  pairs,
  number,
  pct,
  units,
  short,
  weighted,
  confirmed,
  assets,
} from './model.ts'
import { History, Identity, Pages, Wave } from './ui.tsx'
import { Depth } from './Depth.tsx'
import { termDays } from './planning.ts'
import { Ticket, direct } from './Trade.tsx'
import type { Trade } from './protocol.ts'
import type { Address } from 'viem'

type Props = { feed: Feed; account?: Address; connect: () => void; review: (trade: Trade) => void }
const best = (rows: Quote[], lend: boolean) => {
  const s = rows.filter((x) => x.lender !== lend).map((x) => x.rate)
  return s.length ? pct(lend ? Math.max(...s) : Math.min(...s)) : '—'
}
const count = (rows: Quote[], lender: boolean) =>
  number(units(rows.filter((x) => x.lender === lender).reduce((n, o) => n + o.open, 0n)))
function SearchBox({ q, set, placeholder }: { q: string; set: (s: string) => void; placeholder: string }) {
  return (
    <label className="search">
      <Search />
      <input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={q}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  )
}
export function Markets({ books, side,t }: { t:(key:string)=>string;books: Books; side?: string }) {
  const [q, set] = useState(''),
    [tab, choose] = useState('Active'),
    [sort, setSort] = useState(() => {
      const value = readMarketPreference('alpha06:sort')[0]
      return ['Name', 'Recent loans'].includes(value) ? value : 'Orders'
    })
  const [stars, save] = useState(() => readMarketPreference('watch'))
  const [loan, setLoan] = useState('')
  const [pledge, setPledge] = useState('')
  const [temporary, warn] = useState(false)
  function order(value: string) {
    setSort(value)
    if (!persistMarketPreference('alpha06:sort', [value])) warn(true)
  }
  const opened = readMarketPreference('alpha06:opened')
  const rows = books.flatMap(({ id, feed }) =>
    pairs.map((pair) => ({
      id,
      pair,
      assets: tokens(id),
      key: id === 84532 ? pair.id : id + ':' + pair.id,
      orders: feed.orders.filter((o) => o.pair === pair.id && (!o.expiry || o.expiry > Date.now() / 1000)),
      loans: feed.loans.filter((l) => l.pair === pair.id),
    })),
  )
  const list = rows
    .filter(
      ({ pair, orders, loans, assets, key, id }) =>
        assetMatch(pair, loan, pledge) &&
        marketMatches(q, [pair.id, assets[pair.coin], assets[pair.pledge], chains.find(c=>c.id===id)?.name ?? '']) &&
        (tab === 'Active' ? orders.length || loans.length : tab === 'Watchlist' ? stars.includes(key) : true),
    )
    .sort((a, b) =>
      sort === 'Name'
        ? a.pair.id.localeCompare(b.pair.id)
        : sort === 'Recent loans'
          ? b.loans.length - a.loans.length
          : b.orders.length - a.orders.length,
    )
  return (
    <>
      <div className="hero">
        <Wave />
        <div className="eyebrow">
          <span className="dot" /> {t('Test networks')}
        </div>
        <h1>{t(side === 'lend' ? 'Lend' : side === 'borrow' ? 'Borrow' : 'Fixed-rate markets')}<Help topic="markets/explore"/></h1>
        <p>{t('Choose a token pair to lend or borrow at a fixed annual rate.')}</p>
        <div className="metrics">
          {(
            [
              [Layers3, 'Pairs with orders', rows.filter((x) => x.orders.length).length],
              [ArrowUpRight, 'Open orders', rows.reduce((a, r) => a + r.orders.length, 0)],
              [Clock3, 'Recent loans', rows.reduce((a, r) => a + r.loans.length, 0)],
            ] as const
          ).map(([Icon, label, n]) => (
            <div key={label}>
              <span>
                <Icon />
                {t(label)}
              </span>
              <strong>{books.length ? n : '—'}</strong>
            </div>
          ))}
        </div>
      </div>
      <div className="between toolbar">
        <div className="tabs">
          {['Active', 'All pairs', 'Watchlist'].map((filter) => (
            <button aria-pressed={filter === tab} key={filter} onClick={() => choose(filter)}>
              {filter === 'Watchlist' && <Star />}
              {t(filter)}
            </button>
          ))}
        </div>
        <div className="row">
          <SearchBox q={q} set={set} placeholder={t('Search markets')} />
          <label className="sort">
            <ArrowDownUp />
            <select value={sort} aria-label={t('Sort markets')} onChange={(e) => order(e.target.value)}>
              {['Orders', 'Name', 'Recent loans'].map((x) => (
                <option key={x} value={x}>{t(x)}</option>
              ))}
            </select>
          </label>
        </div>
      </div>
      <details className="panel pad marketFilters">
        <summary>{t('Filters and recent markets')}{loan || pledge ? <bdi dir="ltr"> · {loan || t('All')} / {pledge || t('All')}</bdi> : null}</summary>
        <div className="privGrid">
          <label>{t('Loan asset')}<select aria-label={t('Loan asset')} value={loan} onChange={e=>setLoan(e.target.value)}>
            <option value="">{t('All')}</option>{names.map(n=><option key={n}>{n}</option>)}
          </select></label>
          <label>{t('Collateral asset')}<select aria-label={t('Collateral asset')} value={pledge} onChange={e=>setPledge(e.target.value)}>
            <option value="">{t('All')}</option>{names.map(n=><option key={n}>{n}</option>)}
          </select></label>
        </div>
        <button onClick={()=>{setLoan(''); setPledge(''); set('')}}>{t('Clear asset filters and search')}</button>
        <p>{t('Recent markets · this tab and selected networks')}</p>
        {opened.map(k=>rows.find(r=>r.key===k)).filter(r=>r!==undefined).map(r=>
          <a className="between" key={r.key} href={marketLink(r.id, 'markets/'+r.pair.id + (side ? '/' + side : ''))}
            onClick={()=>recordMarket(r.key)}><bdi dir="ltr">{r.pair.coin} / {r.pair.pledge}</bdi> <Badge id={r.id}/></a>)}
        {!opened.some(k=>rows.some(r=>r.key===k)) && <small>{t('No recent markets here.')}</small>}
      </details>
      {tab==='Watchlist' && <small>Watchlist · saved in this browser when storage is available.</small>}
      {temporary && <p role="status">Browser storage unavailable. Changes apply to this view only.</p>}
      <section className="panel pairs">
        <div className="pairline labels">
          <span>Loan / Collateral</span>
          <span>Highest lend APR</span>
          <span>Lowest borrow APR</span>
          <span>{t('Offered')}</span>
          <span>{t('Requested')}</span>
          <span>{t('Orders')}</span>
          <span />
        </div>
        {list.map(({ pair, orders, id, key }) => {
          const starred = stars.includes(key)
          return (
            <div className="pairrow" key={key}>
              <button
                className="icon"
                aria-label={'Watch ' + pair.id+' on '+chains.find(n=>n.id===id)?.name}
                aria-pressed={starred}
                onClick={() => {
                  const next = starred ? stars.filter((x) => x !== key) : [...stars, key]
                  save(next)
                  if (!persistMarketPreference('watch', next)) warn(true)
                }}
              >
                <Star fill={starred ? 'currentColor' : 'none'} />
              </button>
              <a className="pairline" onClick={()=>recordMarket(key)} href={marketLink(id, 'markets/' + pair.id + (side ? '/' + side : ''))}>
                <div>
                  <Identity pair={pair} />
                  <Badge id={id} />
                </div>
                <span className="mint">
                  <small>Lend APR</small>
                  {best(orders, true)}
                </span>
                <span className="blue">
                  <small>Borrow APR</small>
                  {best(orders, false)}
                </span>
                <span>
                  <small>{t('Offered')}</small>
                  <bdi dir="ltr">{count(orders, true)} <em>{pair.coin}</em></bdi>
                </span>
                <span>
                  <small>{t('Requested')}</small>
                  <bdi dir="ltr">{count(orders, false)} <em>{pair.coin}</em></bdi>
                </span>
                <span>{orders.length}</span>
                <ChevronRight />
              </a>
            </div>
          )
        })}
        {!list.length && (
          <p className="empty">
            {tab === 'Watchlist' && !stars.length
              ? 'Use the star beside a market to save it here.'
              : !books.length ? t('Waiting for market data. Check network availability.') : t('No matching markets.')}
            {tab==='Active'&&books.length>0&&<button onClick={()=>choose('All pairs')}>{t('Include empty pairs')}</button>}
          </p>
        )}
      </section>
      <p className="note">
        Posted orders only. Rates are indicative until checked on-chain. Select a market and borrowing date to check
        Auto-lend. Signed orders are excluded.
      </p>
      <div className="between section">
        <h2>
          <ChartNoAxesCombined />
          {t('Recent loans')}<Help topic="settings/activity"/>
        </h2>
        <small>{t('Newest first · Selected networks')}</small>
      </div>
      <section className="panel">
        <History key={books.map(b => b.id).join()} loans={recentLoans(books)} market={(id, pair) => (
          <a className="loanMarket" href={marketLink(id, 'markets/' + pair.id)}>
            <Identity pair={pair} />
            <Badge id={id} />
          </a>
        )} />
      </section>
    </>
  )
}

function Chart({ loans }: { loans: Loan[] }) {
  const data = loans.filter(confirmed).slice(0, 30).reverse(),
    avg = weighted(data)
  if (avg === null) return <p className="empty">No confirmed opening rates for this pair yet.</p>
  const max = Math.max(1, ...data.map((l) => l.initRateBps))
  return (
    <div className="chart">
      <div>
        <small>Volume-weighted opening APR</small>
        <h2>{pct(avg)}<Help topic="markets/interest"/></h2>
        <small>Last {data.length} confirmed loans · oldest first</small>
      </div>
      <div className="bars">
        {data.map((l) => (
          <div key={l.loanId} tabIndex={0} style={{ height: Math.max(3, (l.initRateBps / max) * 100) + '%' }}>
            <span>
              #{l.loanId} · {pct(l.initRateBps)} · {l.initDurationDays}d
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function Book({ rows, account, review, home, market }: { home?: HomeSearch; market?: Pair; rows: Quote[]; account?: string; review: (t: Trade) => void }) {
  const t = useDisplayText()
  const lang = useContext(DisplayLanguage)
  const words = limitText[lang]
  const [limits, setLimits] = useState(() => initialLimits(home, market))
  const { low, high, coin, home: scope } = limits
  const { accepts, error } = amountFilter(limits, account)
  const [q, set] = useState(''),
    [side, choose] = useState(home ? home.lend ? 'Borrowers' : 'Lenders' : 'All'),
    [term, days] = useState(''),
    [sort, order] = useState('APR by side')
  const list = rows
    .filter(
      (o) =>
        accepts(o) &&
        (!term || o.days === Number(term)) &&
        (side === 'All' || o.lender === (side === 'Lenders')) &&
        (o.pair + ' #' + o.id + ' ' + o.owner).toLowerCase().includes(q.trim().toLowerCase()),
    )
    .sort((a, b) =>
      sort === 'Newest'
        ? b.id - a.id
        : sort === 'Shortest term'
          ? a.days - b.days
          : Number(b.lender) - Number(a.lender) || (a.lender ? 1 : -1) * (a.rate - b.rate),
    )
  const max = list.reduce((n, x) => (x.open > n ? x.open : n), 1n)
  return (
    <>
      <div className="row controls">
        <SearchBox q={q} set={set} placeholder={words[8]} />
        <select disabled={!!scope} value={side} aria-label={t('Order side')} onChange={(e) => choose(e.target.value)}>
          {['All', 'Lenders', 'Borrowers'].map((x) => (
            <option key={x} value={x}>{t(x)}</option>
          ))}
        </select>
        <div className="termFilter"><select value={term} aria-label={t('Loan term')} onChange={(e) => days(e.target.value)}>
          <option value="">{t('All terms')}</option>
          {[...new Set(rows.map((o) => o.days))]
            .sort((a, b) => a - b)
            .map((n) => (
              <option value={n} key={n}>
                {n} {t('days')}
              </option>
            ))}
        </select>
        <Help topic="markets/order-term" /></div>
        <select value={sort} aria-label={t('Sort orders')} onChange={(e) => order(e.target.value)}>
          {['APR by side', 'Newest', 'Shortest term'].map((x) => (
            <option key={x} value={x}>{t(x)}</option>
          ))}
        </select>
      </div>
      <div className="orderLimits">
        {scope && <div className="limitsContext">
          <bdi>{scope.pair.coin} / {scope.pair.pledge}</bdi>
          {scope.complete && <>
            <bdi>APR {scope.lend ? '≥' : '≤'} {scope.apr}%</bdi>
            <bdi>{scope.lend ? '≤' : '≥'} {scope.date} UTC</bdi>
            {!scope.lend && <bdi>{t('Collateral')} ≤ {scope.security} {scope.pair.pledge}</bdi>}
          </>}
          <a href="#/home">{t('Home')}</a>
        </div>}
        <div className="limitInputs">
          <label>{words[1]}
            <select value={coin} disabled={!!scope || !!market}
              onChange={e=>setLimits({...initialLimits(),coin:e.target.value})}>
              <option value="">{t('All')}</option>
              {names.map(name=><option key={name}>{name}</option>)}
            </select>
          </label>
          {(['low','high'] as const).map((key,i)=><label key={key}>
            {words[i+2]} <bdi>{coin}</bdi>
            <input disabled={!coin} dir="ltr" inputMode="decimal" placeholder="0.00" value={limits[key]}
              aria-describedby="orderBoundsHint" aria-invalid={error==='range'} onChange={e=>setLimits({...limits,[key]:e.target.value})}/>
          </label>)}
          <button onClick={()=>{ if (scope) { location.hash = '#/orders'; return } setLimits(initialLimits(undefined,market)); choose('All'); days(''); set(''); order('APR by side') }}>{words[5]}</button>
        </div>
        {error ? <p role="alert" id="orderBoundsHint">{words[error==='range'?4:7]}</p>
          : <small id="orderBoundsHint">{words[6]}</small>}
      </div>
      {error ? null : !list.length ? (
        <p className="empty">{t('No matching posted orders.')}</p>
      ) : (
        <Pages
          key={JSON.stringify([q, side, sort, term, coin, low, high, !!scope])}
          rows={list}
          render={(slice) => (
            <div>
              {slice.map((o) => {
                const pair = pairs.find((x) => x.id === o.pair)!,
                  mine = account?.toLowerCase() === o.owner.toLowerCase()
                return (
                  <div className="order" key={String(o.network ?? networkId) + ':' + o.id}>
                    <span className={o.lender ? 'mint' : 'blue'}>
                      {t(o.lender ? 'Lender' : 'Borrower')} #{o.id}
                      <Badge id={o.network ?? networkId} />
                      <small>
                        {pair.coin} / {pair.pledge}
                      </small>
                    </span>
                    <b>
                      {pct(o.rate)}
                      <small>{o.days} {t('days')}{o.dueBy ? ' '+t('if filled now')+' · '+t('Due by')+' '+utcStamp(o.dueBy) : ''}</small>
                    </b>
                    <span className="volume">
                      <i style={{ width: Number((o.open * 100n) / max) + '%' }} />
                      {number(units(o.open))} {pair.coin}
                      <small>{t('Listed')}</small>
                    </span>
                    <span>
                      {number(units(o.filled ? o.open : o.direct))} {pair.coin}
                      <small>{o.filled ? t('Match only') : t('Direct take')}</small>
                    </span>
                    {o.network && o.network !== networkId ? (
                      <a href={marketLink(o.network, 'markets/' + pair.id + '/' + (o.lender ? 'borrow' : 'lend'))}>
                        {t('Open market')} →
                      </a>
                    ) : (
                      <button disabled={mine || o.filled} onClick={() => review(direct(pair, o))}>
                        {t(mine ? 'Yours' : o.filled ? 'Partial' : o.lender ? 'Borrow' : 'Lend')}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        />
      )}
      <p className="note">
        {t('Direct takes use the displayed term and direct amount. A direct take can close a larger request at its minimum. Matching can split some orders. APRs are posted quotes and may change.')}
      </p>
    </>
  )
}

function CompareNetworks({ pair, lend, account }: { pair: Pair; lend: boolean; account?: Address }) {
  const t = useDisplayText()
  const [open, setOpen] = useState(false)
  const { all, states } = useNetworks(open ? 'home' : 'off', undefined, false)
  return (
    <details className="panel pad comparison" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t('Compare this pair across networks')}</summary>
      <strong>Network availability<Help topic="settings/networks"/></strong>
      <p>
        Other networks use separate tokens and balances. These indicative rates include all terms and exclude your own
        orders and Auto-lend. Opening a market starts a new draft.
      </p>
      {states
        .filter((n) => n.id !== networkId)
        .map((n) => {
          const book = all.find((b) => b.id === n.id)
          const rows = book?.feed.orders.filter(
            (o) =>
              o.pair === pair.id &&
              o.lender !== lend &&
              o.owner.toLowerCase() !== account?.toLowerCase() &&
              (!o.expiry || o.expiry > Date.now() / 1000),
          )
          return (
            <a
              className="between"
              key={n.id}
              href={marketLink(n.id, 'markets/' + pair.id + (lend ? '/lend' : '/borrow'))}
            >
              <Badge id={n.id} />
              <span>
                {!rows
                  ? n.state
                  : !rows.length
                    ? 'No matching orders'
                    : count(rows, !lend) +
                      ' ' +
                      pair.coin +
                      (lend ? ' requested · Highest lend APR ' : ' offered · Lowest borrow APR ') +
                      best(rows, lend)}
              </span>
              <ArrowRight aria-hidden="true" />
            </a>
          )
        })}
    </details>
  )
}

export function Market({
  initialLend,initialPost,viewer,
  draft,
  pair,
  feed,
  account,
  review,
  connect,
  dock,
}: Props & { viewer?: Address; initialLend: boolean;initialPost:boolean; draft?: Renewal; pair: Pair; dock: (node: HTMLDivElement | null) => void }) {
  const selectedProvider = useWalletProvider()
  const recent = useSyncExternalStore(subscribe, () => (account ? confirmations(account) : undefined))
  const [extra, setExtra] = useState<{
    account: Address
    recent: typeof recent
    data: Awaited<ReturnType<typeof import('./protocol.ts').recentOffers>>
  }>()
  const [checking, check] = useState(false)
  const [failed, fail] = useState(false)
  useEffect(() => {
    if (!extra) return
    const timer = setTimeout(() => setExtra(undefined), 60000)
    return () => clearTimeout(timer)
  }, [extra])
  const verified = extra && account === extra.account && recent === extra.recent ? extra.data : undefined
  async function catchUp() {
    if (!account || checking) return
    check(true)
    fail(false)
    setExtra(undefined)
    try {
      const { recentOffers } = await import('./protocol.ts')
      if (!selectedProvider) throw Error()
      setExtra({ account, recent, data: await recentOffers(account, selectedProvider, pair, feed.orders) })
    } catch {
      fail(true)
    } finally {
      check(false)
    }
  }
  const current = verified ? mergeMarket(feed, verified.changes, verified.snapshot) : feed
  useOrderClock(current.orders)
  const now = Date.now()
  const orders = currentOrders(current.orders, now / 1000).filter((x) => x.pair === pair.id),
    loans = feed.loans.filter((l) => l.pair === pair.id)
  const [picked, copy] = useState<PickRate>()
  const text = useDisplayText()
  const [tab, choose] = useState('Order book')
  const [date, setDate] = useState('')
  const [budget, setBudget] = useState<MarketIntent>({ apr: 0, amount: 0n, mode: 'find' })
  const [lend, setLend] = useState(initialLend)
  const keepBookVisible = budget.mode !== 'find'
  const marketColumn = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const column = marketColumn.current
    if (!column || !keepBookVisible || typeof ResizeObserver === 'undefined') return
    // Let tall books scroll to their last row before pinning beside the longer order or rule form.
    const observer = new ResizeObserver(() => {
      column.style.setProperty('--market-height', column.offsetHeight + 'px')
    })
    observer.observe(column)
    return () => {
      observer.disconnect()
      column.style.removeProperty('--market-height')
    }
  }, [keepBookVisible])
  // Re-evaluate the UTC term even if the market feed is idle.
  const [, refreshTerm] = useState(0)
  useEffect(() => {
    const refresh = () => refreshTerm(value => value + 1)
    const timer = setInterval(refresh, 15000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  const days = termDays(date, now)
  const snapshot = termSnapshot(orders, pair.id, now, viewer ?? account, lend, days, budget.draft, feed.time)
  return (
    <>
      <a href="#/markets" className="back">
        <ArrowLeft />
        {text('All markets')}
      </a>
      <div className="between">
        <h1 className="pairHeading">
          <Identity pair={pair} /><Help topic="markets/pair" />
        </h1>
        <span className="tag"><Badge id={networkId} /></span>
      </div>
      <div className="pairDetails">
        <CompareNetworks pair={pair} lend={lend} account={account} />
        <TokenChecks key={pair.id} pair={pair} />
      </div>
      {!orders.some(o=>!o.expiry||o.expiry>Date.now()/1000)&&<div className="panel pad">
        <strong>{text('No open direct orders in this snapshot')}</strong>
        <p>Auto-lend and posted orders have separate availability. Funding depends on matching. Cancelling an unfilled order releases its reserved funds.</p>
        <div className="networks"><a href={'#/markets/'+pair.id+'/post-lend'}>{text('Post lending offer')}</a><a href={'#/markets/'+pair.id+'/post-borrow'}>{text('Post borrowing request')}</a></div>
      </div>}
      {account && (
        <div className="between orderCheck">
          <small role="status">
            {failed
              ? 'Could not check recent orders. Showing the indexed book.'
              : verified
                ? 'Checked ' +
                  verified.changes.length +
                  ' market orders at block ' +
                  verified.snapshot.block +
                  ' · included for up to one minute.'
                : 'Index delayed? Check recent orders for this pair with your wallet.'}
          </small>
          <button disabled={checking} onClick={catchUp}>
            {checking ? 'Checking…' : 'Check recent orders'}
          </button>
        </div>
      )}
      <button
        className="jumpBook"
        onClick={() => {
          choose('Order book')
          document.querySelector('.marketTabs')?.scrollIntoView()
        }}
      >
        {text('View order book')} ↓
      </button>
      <div className="desk">
        <div ref={marketColumn} className={keepBookVisible ? 'besideTicket' : undefined}>
          <div className="tabs marketTabs">
            {['Order book', 'Rates', 'Orders', 'Loan history', 'Risk'].map((t) => (
              <button aria-pressed={tab === t} key={t} onClick={() => choose(t)}>
                {text(t)}
              </button>
            ))}
          </div>
          <section className="panel">
            {tab === 'Rates' ? (
              <Chart loans={loans} />
            ) : tab === 'Order book' ? (
              <Depth
                date={date}
                key={[pair.id, days, account, viewer].join('/')}
                pick={(selection) => {
                  setLend(selection.lend)
                  copy({ ...selection, reset: selection.lend !== lend })
                  document.querySelector('.ticket')?.scrollIntoView({ block: 'start' })
                }}
                budget={budget}
                lend={lend}
                snapshot={snapshot}
                setDate={setDate}
                pair={pair}
                rows={orders}
                account={account}
                days={days}
                viewer={viewer}
                review={review}
              />
            ) : tab === 'Orders' ? (
              <Book key={pair.id} market={pair} rows={orders} account={account} review={review} />
            ) : tab === 'Loan history' ? (
              <History loans={loans} />
            ) : (
              <div className="pad">
                <h2>What can go wrong?<Help topic="markets/risks"/></h2>
                <p>
                  A drop in collateral value can trigger liquidation. The lender may recover less than the loan. Each
                  loan has its own deadline and collateral.
                </p>
                <p>
                  Fixed APR is an annual rate. Actual interest depends on how long the loan runs and whether early
                  repayment reduces interest. Pauses can delay repayment.
                </p>
                {[pair.coin, pair.pledge].map((c) => (
                  <p key={c}>
                    {c} ·{' '}
                    <a
                      target="_blank"
                      rel="noreferrer"
                      href={network.blockExplorers.default.url + '/token/' + assets[c]}
                    >
                      {short(assets[c])}
                    </a>
                  </p>
                ))}
              </div>
            )}
          </section>
          <div ref={dock} />
          {!account && (
            <section className="between panel pad section">
              <span>See your positions and orders for this pair</span>
              <button onClick={connect}><WalletAction /></button>
            </section>
          )}
        </div>
        <Ticket initialPost={initialPost} snapshot={snapshot}
          compareTerm={() => {
            choose('Order book')
            requestAnimationFrame(() => {
              const panel = document.getElementById('date-sources')
              panel?.focus({preventScroll:true})
              panel?.scrollIntoView({block:'start'})
            })
          }}
          draft={draft}
          picked={picked}
          setBudget={setBudget}
          orders={orders}
          lend={lend}
          set={setLend}
          date={date}
          setDate={setDate}
          days={days}
          pair={pair}
          account={account}
          connect={connect}
          review={review}
        />
      </div>
    </>
  )
}
