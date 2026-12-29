import { useContext, useState, useEffect, useRef } from 'react'
import type { Address } from 'viem'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { useTransactionText } from './transactionContext.ts'
import { matchText } from './matchText.ts'
import { marketText } from './help/marketText.ts'
import { Help } from './help/Guide.tsx'
import { Token } from './ui.tsx'
import { network } from './chains.ts'
import { Badge } from './Networks.tsx'
import { pairs, parse, exact, pct, type Feed, type Pair } from './model.ts'
import { currentOrders, dueWindow, utcStamp } from './datedOrder.ts'
import { termDays } from './planning.ts'
import { schedule, usable } from './calendar.ts'
import { EndDate } from './EndDate.tsx'
import { LtvChoices } from './LtvChoices.tsx'
import { RiskRange } from './RiskRange.tsx'
import { usePairRisk } from './usePairRisk.ts'
import { draftMetrics, targetAmount } from './ltv.ts'
import { useAccess, PairAccess } from './PairAccess.tsx'
import type { Trade } from './protocol.ts'
import { suggestedFill } from './orderBook.ts'
import { busyPairs, quickMatches } from './quickMatch.ts'
import { quickWords } from './quickWords.ts'
import './quick.css'

type Props = { feed?: Feed; account?: Address; review: (trade: Trade) => void; connect: () => void }

export function QuickStart(props: Props) {
  const t = useDisplayText()
  const words = quickWords[useContext(DisplayLanguage)]
  const [lend, side] = useState(true)
  const [id, choose] = useState('')
  const [time, tick] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 10000)
    return () => clearInterval(timer)
  }, [])
  const ranked = busyPairs(pairs, props.feed?.orders ?? [], time / 1000)
  const pair = pairs.find((p) => p.id === id)
  return (
    <section className="panel quick">
      <div className="quickHead">
        <div className="switch">
          {[true, false].map((value) => (
            <button key={String(value)} aria-pressed={lend === value} onClick={() => side(value)}>
              {t(value ? 'Lend' : 'Borrow')}
            </button>
          ))}
        </div>
        <Badge id={network.id} />
      </div>
      <label>
        {words[0]}
        <select value={id} onChange={(e) => choose(e.target.value)}>
          <option value="">{words[1]}</option>
          {ranked.map(({ pair: p, count }) => (
            <option key={p.id} value={p.id}>
              {p.coin} / {p.pledge}
              {props.feed ? ' · ' + count : ''}
            </option>
          ))}
        </select>
      </label>
      {pair && (
        <SimpleOrder key={pair.id + String(lend)} {...props} pair={pair} lend={lend} time={time} />
      )}
      <div className="quickFoot">
        <a href={'#/markets/' + (pair ? pair.id + (lend ? '/lend' : '/borrow') : lend ? 'lend' : 'borrow')}>
          {words[2]} →
        </a>
        <a href="#/markets/rent">{t('NFT rentals')} →</a>
      </div>
    </section>
  )
}

function SimpleOrder({
  pair,
  lend,
  time,
  feed,
  account,
  review,
  connect,
}: Props & { pair: Pair; lend: boolean; time: number }) {
  const lang = useContext(DisplayLanguage)
  const w = quickWords[lang]
  const t = useDisplayText(),
    tx = useTransactionText(),
    m = marketText(lang)
  const [amount, setAmount] = useState(''),
    [security, setSecurity] = useState(''),
    [date, setDate] = useState('')
  const [apr, setApr] = useState(''),
    [target, setTarget] = useState<number>()
  const [allow, split] = useState(false)
  // Keep the draft on first connection, reset wallet choices on disconnect or switch.
  const previousAccount = useRef(account)
  useEffect(() => {
    if (previousAccount.current) {
      split(false)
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
  const list = quickMatches(
    rows,
    { lend, pair: pair.id, account, amount: a, collateral: lend ? 0n : c, apr: rate, days },
    time / 1000,
  )
  const deadline = lend ? undefined : dueWindow(date)
  const offer = lend ? schedule(date, days) : undefined
  const floor = access.data?.minimum
  const minimum = allow && access.data?.split && floor !== undefined ? suggestedFill(a, floor) : a
  const posting =
    ready &&
    c > 0n &&
    !!metrics &&
    !!r &&
    metrics.target <= r.upper &&
    metrics.hf >= r.required &&
    floor !== undefined &&
    a >= floor &&
    (lend
      ? !!offer && usable(offer, days, BigInt(Math.floor(time / 1000)), 0n)
      : !!deadline && deadline.expiry > time / 1000)
  return (
    <div className="quickLayout">
      <div className="quickForm">
        <div className="quickHead">
          <span className="quickCoins">
            <Token coin={pair.coin} />
            <Token coin={pair.pledge} />
          </span>
          <span>
            {w[3]} <b>{market[0] ? pct(market[0].rate) : '—'}</b> <Help topic="markets/interest" />
          </span>
        </div>
        <div className="quickFields">
          <label>
            {m(lend ? 'toLend' : 'toBorrow')}
            <span className="input">
              <input
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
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
        <EndDate compact date={date} setDate={setDate} label={w[lend ? 4 : 5]} topic="borrowing/timing" showHelp />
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
        <h3>
          {w[6]} <Help topic="markets/orders" />
        </h3>
        <small>
          {feed ? (
            <>
              {w[7]} · <time>{new Date(feed.time).toLocaleString(lang)}</time>
            </>
          ) : (
            t('Waiting for market data')
          )}
        </small>
        {!ready && <p>{lend ? m('toLend') + ' · ' + m('minRate') + ' · ' + w[4] : w[12]}</p>}
        {ready && !!feed && !list.length && <p>{w[8]}</p>}
        {list.map((o) => (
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
                review({ pair, lend, amount: o.direct, collateral: o.collateral, days: o.days, rate: o.rate, take: o })
              }
            >
              {matchText(lang)('review')} #{o.id}
            </button>
          </div>
        ))}
        {ready && (
          <details>
            <summary>{w[9]}</summary>
            <p>{w[lend ? 10 : 11]}</p>
            {lend &&
              (r?.prices ? (
                <LtvChoices upper={Number(r.upper)} value={target} change={setTarget} />
              ) : (
                <button onClick={refresh}>
                  {t('Prices unavailable')} · {t('Refresh')}
                </button>
              ))}
            {lend && (
              <p>
                {m('required')} · {c ? exact(c) : '—'} {pair.pledge}
              </p>
            )}
            {account && !access.ready && <PairAccess state={access} account={account} connect={connect} />}
            {access.data?.split && (
              <label className="check">
                <input type="checkbox" checked={allow} onChange={(e) => split(e.target.checked)} />
                {m('allowPart')} · {tx('Minimum per fill')} {exact(minimum)} {pair.coin}
              </label>
            )}
            {(deadline || offer) && (
              <small>
                {tx('Funding closes')} · {utcStamp(deadline?.expiry ?? Number(offer!.cutoff))}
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
                    schedule: offer,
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
