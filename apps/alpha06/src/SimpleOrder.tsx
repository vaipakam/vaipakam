import { usePendingInstant } from './usePendingInstant.ts'
import { FillEstimate } from './FillEstimate.tsx'
import { useLoanBudget } from './useLoanBudget.ts'
import { ruleText, ruleReuse } from './ruleCopy.ts'
import { lazy, Suspense, useContext, useState, useEffect, useRef } from 'react'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { useTransactionText } from './transactionContext.ts'
import { matchText } from './matchText.ts'
import { marketText } from './help/marketText.ts'
import { Help } from './help/Guide.tsx'
import { Token } from './ui.tsx'
import { parse, exact, pct, type Pair } from './model.ts'
import { currentOrders, dueWindow, utcStamp } from './datedOrder.ts'
import { termDays } from './planning.ts'
import { EndDate } from './EndDate.tsx'
import { RiskRange } from './RiskRange.tsx'
import { usePairRisk } from './usePairRisk.ts'
import { draftMetrics, targetAmount } from './ltv.ts'
import { useAccess, PairAccess } from './PairAccess.tsx'
import { suggestedFill } from './orderBook.ts'
import { quickMatches } from './quickMatch.ts'
import { quickWords } from './quickWords.ts'
import { SlidersHorizontal } from 'lucide-react'
import { limitText } from './limitText.ts'
import type { Props } from './QuickStart.tsx'

const HomeRoutes = lazy(() => import('./HomeRoutes.tsx'))
const HomeFunding = lazy(() => import('./HomeFunding.tsx'))
const HomeAuto = lazy(() => import('./HomeAuto.tsx'))
export default function SimpleOrder({
  pair,
  lend,
  time,
  feed,
  account,
  review,
  connect,
  advanced,
  previous,
}: Props & { pair: Pair; lend: boolean; time: number }) {
  const lang = useContext(DisplayLanguage)
  const w = quickWords[lang]
  const t = useDisplayText(),
    tx = useTransactionText(),
    m = marketText(lang)
  const restore = previous?.pair.id === pair.id && previous.lend === lend ? previous : undefined
  const [amount, setAmount] = useState(restore?.amount ?? ''),
    [security, setSecurity] = useState(restore?.security ?? ''),
    [date, setDate] = useState(restore?.date ?? '')
  const [apr, setApr] = useState(restore?.apr ?? ''),
    [target, setTarget] = useState<number>()
  const [smaller, chooseSmaller] = useState(false)
  const [chosen, setChosen] = useState<bigint>()
  const [allow, split] = useState(false)
  // Keep the draft on first connection, reset wallet choices on disconnect or switch.
  const previousAccount = useRef(account)
  useEffect(() => {
    if (previousAccount.current) {
      split(false)
      chooseSmaller(false)
      setTarget(undefined)
    }
    previousAccount.current = account
  }, [account])
  const access = useAccess(pair, account)
  const { result: r, refresh } = usePairRisk(pair, account)
  const a = parse(amount),
    rate = Number(parse(apr, 2)),
    days = termDays(date, time)
  const c =
    target && r?.prices && target <= r.upper
      ? (targetAmount(r.prices, true, a, BigInt(target), r) ?? 0n)
      : target
        ? 0n
        : parse(security)
  const metrics = r?.prices && draftMetrics(r.prices, a, c, r.line)
  const rows = currentOrders(feed?.orders ?? [], Math.floor(time / 1000))
  const market = rows
    .filter(
      (o) =>
        o.direct > 0n &&
        o.collateral > 0n &&
        Number.isInteger(o.rate) &&
        o.rate >= 0 &&
        o.rate <= 10000 &&
        o.pair === pair.id &&
        o.lender !== lend &&
        !o.filled &&
        o.open >= o.direct &&
        o.owner.toLowerCase() !== account?.toLowerCase() &&
        o.pro &&
        o.partial,
    )
    .sort((x, y) => (lend ? y.rate - x.rate : x.rate - y.rate))
  const ready = a > 0n && rate > 0 && rate <= 10000 && days > 0 && (lend || c > 0n)
  const query = { lend, pair: pair.id, account, amount: a, collateral: lend ? 0n : c, apr: rate, days }
  const pending = usePendingInstant(account)
  const list = quickMatches(rows, query, time / 1000)
  const deadline = lend ? undefined : dueWindow(date)
  const budget = useLoanBudget(account, pair.id, lend, a, setAmount, review)
  const floor = access.data?.minimum
  useEffect(() => setChosen(undefined), [account, pair.id, a, floor, lend, allow, access.data?.split])
  const minimum = allow && access.data?.split && floor !== undefined
    ? chosen && chosen >= floor && chosen < a ? chosen : suggestedFill(a, floor, smaller)
    : a
  const posting =
    ready &&
    c > 0n &&
    !!metrics &&
    !!r &&
    metrics.target <= r.upper &&
    metrics.hf >= r.required &&
    floor !== undefined &&
    a >= floor &&
    !!deadline &&
    deadline.expiry > time / 1000
  return (
    <div className="quickLayout">
      <div className="quickForm">
        <div className="quickRate">
          <span>
            {w[3]} <b>{market[0] ? pct(market[0].rate) : '—'}</b> <Help topic="markets/interest" />
          </span>
        </div>
        <div className="quickFields">
          <label>
            {lend ? ruleText(lang)('Maximum lent at once') : m('toBorrow')}
            <span className="input">
              <input
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                onChange={(e) => { budget.clear(); setAmount(e.target.value) }}
              />
              <Token coin={pair.coin} />
              {pair.coin}
            </span>
          </label>
          <label>
            {lend ? m('minRate') : tx('Maximum APR')}
            <span className="input">
              <input inputMode="decimal" placeholder="0.00" value={apr} onChange={(e) => setApr(e.target.value)} />%
            </span>
          </label>
        </div>
        {budget.updated && <small role="status">{matchText(lang)('remaining')} · {exact(a)} {pair.coin}</small>}
        <EndDate
          compact
          date={date}
          setDate={setDate}
          label={w[lend ? 4 : 5]}
          topic={lend ? 'lending/auto-lend' : 'borrowing/timing'}
          showHelp
        />
        {lend && (
          <section className="homeRule">
            <h3>
              Auto-lend <Help topic="lending/auto-lend" />
            </h3>
            <small>{ruleReuse(lang)}</small>
            {ready &&
              (!account ? (
                <button className="primary" onClick={connect}>
                  {t('Connect wallet')}
                </button>
              ) : !access.ready ? (
                <PairAccess state={access} account={account} connect={connect} />
              ) : (
                <Suspense fallback={<small>{t('Loading…')}</small>}>
                  <HomeAuto key={account} pair={pair} account={account} time={time} date={date} cap={a} rate={rate} />
                </Suspense>
              ))}
            <a className="oneTimeOffer" href={'#/markets/' + pair.id + '/post-lend'}>
              {ruleText(lang)('Post a one-time lending offer')} →
            </a>
          </section>
        )}
        {!lend && (
          <label>
            {tx('Collateral to lock')}
            <span className="input">
              <input
                inputMode="decimal"
                value={target ? (c ? exact(c) : '') : security}
                placeholder="0.00"
                onChange={(e) => {
                  setTarget(undefined)
                  setSecurity(e.target.value)
                }}
              />
              <Token coin={pair.pledge} />
              {pair.pledge}
            </span>
          </label>
        )}
        {!lend &&
          a > 0n &&
          (r?.prices ? (
            <RiskRange
              upper={Number(r.upper)}
              line={r.line}
              value={target ?? (metrics ? Number(metrics.target) : undefined)}
              metrics={metrics}
              change={setTarget}
            />
          ) : (
            <button onClick={refresh}>
              {t('Prices unavailable')} · {t('Refresh')}
            </button>
          ))}
        {!lend && metrics && (
          <small>
            LTV · <bdi>{pct(Number(metrics.target))}</bdi>
          </small>
        )}
      </div>
      <section className="quickResults">
        <div className="quickFilterHead">
          <h3>
            {w[6]} <Help topic="markets/orders" />
          </h3>
          <button
            className="moreOrders"
            onClick={() =>
              advanced({
                pair,
                lend,
                amount,
                apr,
                date,
                security: target ? (c ? exact(c) : '') : security,
                complete: ready,
              })
            }
          >
            <SlidersHorizontal size={16} aria-hidden />
            {limitText[lang][0]}
          </button>
        </div>
        {lend && <small>{w[10]}</small>}
        {account && <Suspense fallback={null}>
          <HomeRoutes key={account + pair.id} pair={pair} rows={rows} query={query} now={time / 1000}
            access={access.data} ready={ready && access.ready && !!feed} review={budget.open} />
        </Suspense>}
        {!pending && !lend && ready && <h3>{matchText(lang)('offers')}</h3>}
        <small>
          {feed ? (
            <>
              {w[7]} · <time>{new Date(feed.time).toLocaleString(lang)}</time>
            </>
          ) : (
            t('Waiting for market data')
          )}
        </small>
        {!ready && <p>{lend ? ruleText(lang)('Maximum lent at once') + ' · ' + m('minRate') + ' · ' + w[4] : w[12]}</p>}
        {(lend || !pending) && ready && !!feed && !list.length && <p>{w[8]}</p>}
        {(lend || !pending) && list.map((o) => (
          <div key={o.id} className="quickRow">
            <div>
              <strong>
                {exact(o.direct)} {pair.coin} · {pct(o.rate)} APR
              </strong>
              <small>
                {t('Collateral')} · {exact(o.collateral)} {pair.pledge} · {o.days} {t(o.days === 1 ? 'day' : 'days')}
              </small>
              {o.dueBy && (
                <small>
                  {tx('Due by')} · {utcStamp(o.dueBy)}
                </small>
              )}
            </div>
            <button
              onClick={() =>
                budget.open({ pair, lend, amount: o.direct, collateral: o.collateral, days: o.days, rate: o.rate, take: o })
              }
            >
              {matchText(lang)('review')} #{o.id}
            </button>
          </div>
        ))}
        {!lend &&
          ready &&
          deadline &&
          deadline.expiry > time / 1000 &&
          (account ? (
            <Suspense fallback={<small>{t('Loading…')}</small>}>
              <HomeFunding
                key={account}
                pair={pair}
                time={time}
                account={account}
                amount={a}
                minimum={minimum}
                collateral={c}
                apr={rate}
                dueBy={deadline.dueBy}
              />
            </Suspense>
          ) : (
            <section className="homeFunding quickHead">
              <h3>
                Auto-lend <Help topic="lending/auto-lend" />
              </h3>
              <button type="button" onClick={connect}>
                {t('Connect wallet')}
              </button>
            </section>
          ))}
        {!lend && ready && (
          <details>
            <summary>{w[9]}</summary>
            <p>{w[11]}</p>
            {account && !access.ready && <PairAccess state={access} account={account} connect={connect} />}
            {access.data?.split && (
              <div className="fillPermission">
                <label className="check">
                  <input type="checkbox" checked={allow} onChange={(e) => { split(e.target.checked); chooseSmaller(false) }} />
                  {m('allowPart')} · {tx('Minimum per fill')} {exact(minimum)} {pair.coin}
                </label>
                <Help topic="markets/terms"/>
              </div>
            )}
            {allow && access.data?.split && floor !== undefined && <>
              {suggestedFill(a, floor, true) < suggestedFill(a, floor) &&
                <label className="check"><input type="checkbox" checked={smaller && !chosen}
                  onChange={e => { setChosen(undefined); chooseSmaller(e.target.checked) }} />{matchText(lang)('smallParts')}</label>}
              <FillEstimate key={account + ':' + pair.id + a} amount={a} floor={floor} current={minimum} coin={pair.coin}
                apply={value => { chooseSmaller(false); setChosen(value) }}/>
              {minimum < a && <small>{matchText(lang)('closes')}</small>}
            </>}
            {deadline && (
              <small>
                {tx('Funding closes')} · {utcStamp(deadline.expiry)}
              </small>
            )}
            {account && !posting && <small>{w[12]}</small>}
            <button
              className="primary"
              disabled={!!account && (!posting || !access.ready)}
              onClick={() => {
                if (!account) return connect()
                if (posting && access.ready)
                  review({
                    pair,
                    lend,
                    amount: a,
                    collateral: c,
                    days,
                    rate,
                    limit: true,
                    deadline,
                    minimum: minimum < a ? minimum : undefined,
                  })
              }}
            >
              {account ? t('Review terms') : t('Connect wallet')}
            </button>
          </details>
        )}
      </section>
    </div>
  )
}
