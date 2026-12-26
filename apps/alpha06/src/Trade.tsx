import { useAdvancedText, useTransactionText } from './transactionContext.ts'
import type { MarketIntent, TermSnapshot } from './termComparison.ts'
import { matchText, differenceLabels, preferenceNotes } from './matchText.ts'
import { Lender } from './LoanParts.tsx'
import { marketText } from './help/marketText.ts'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import {dueWindow,utcStamp} from './datedOrder.ts'
import { DraftRisk } from './DraftRisk.tsx'
import { WalletAction } from './walletContext.ts'
import { Help } from './help/Guide.tsx'
import {network} from './chains.ts'
import type { Renewal } from './planning.ts'
import { ruleText } from './ruleCopy.ts'
import { schedule, usable, durationLabel, localCutoff, timeRemaining } from './calendar.ts'
import { InstantBorrow } from './Instant.tsx'
import { Allocation } from './Allocation.tsx'
import { allocate, type Preference } from './routing.ts'
import { suggestedFill, type PickRate } from './orderBook.ts'
import { Slider } from './Slider.tsx'
import { PairAccess, useAccess } from './PairAccess.tsx'
import { useContext, useId, useState, useEffect, useLayoutEffect } from 'react'
import { ArrowRight } from 'lucide-react'
import { type Address } from 'viem'
import { type Pair, type Quote, compactBalance, exact, number, units, parse } from './model.ts'
import { MarketAuto } from './Auto.tsx'
import { EndDate } from './EndDate.tsx'
import { smallerLoan, directSearch, alternatives, utcDate } from './planning.ts'
import { Token, Pages } from './ui.tsx'
import { type Trade } from './protocol.ts'

function approx(n: bigint) {
  const text = number(units(n))
  return (text.replaceAll(',', '') === exact(n) ? '' : '≈ ') + text
}
export function Ticket({initialPost, compareTerm, snapshot,
  draft,
  picked,
  setBudget,
  pair,
  lend,
  set,
  date,
  setDate,
  days: d,
  orders,
  account,
  connect,
  review,
}: {
  snapshot: TermSnapshot
  compareTerm: () => void
  initialPost:boolean; draft?: Renewal
  picked?: PickRate
  setBudget: (x: MarketIntent) => void
  pair: Pair
  lend: boolean
  set: (value: boolean) => void
  date: string
  setDate: (value: string) => void
  days: number
  orders: Quote[]
  account?: Address
  connect: () => void
  review: (trade: Trade) => void
}) {
  const txText = useTransactionText()
  const advanced = useAdvancedText()
  const language = useContext(DisplayLanguage)
  const m = marketText(language)
  const msg = matchText(language)
  const rule = ruleText(language)
  const t = useDisplayText()
  const timingId = useId()
  const aprId = useId()
  const access = useAccess(pair, account)
  const [preference, prefer] = useState<Preference>('balanced')
  const [find, mode] = useState(!draft&&!initialPost)
  const [auto, automate] = useState(false)
  const [principal, amount] = useState(draft ? exact(draft.amount) : ''),
    [security, lock] = useState(''),
    [apr, rate] = useState('')
  const a = parse(principal),
    c = parse(security),
    r = Number(parse(apr, 2))
  const floor = access.data?.minimum ?? 0n
  const [allow, toggle] = useState(true)
  const [custom, minimize] = useState('')
  const split = allow && access.data?.split === true
  const minimum = custom ? parse(custom) : suggestedFill(a, floor)
  const partial = split && minimum < a
  const validMinimum = !split || (minimum >= floor && minimum > 0n && minimum <= a)
  useEffect(() => {
    if (!picked) return
    if (picked.reset) {
      amount('')
      lock('')
      minimize('')
    }
    mode(false)
    automate(false)
    rate(String(picked.rate / 100))
  }, [picked])
  const [termMode, setTermMode] = useState(draft ? 'Due on' : 'Due by')
  const [before, cutoff] = useState('')
  const dated = termMode !== 'Fixed term' && !find && !lend
  const by = dated && termMode === 'Due by'
  const deadline = by ? dueWindow(date) : undefined
  const [, tick] = useState(0)
  useEffect(() => {
    if (!dated) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [dated])
  const windowEnd = dated && !by ? schedule(date, d, before) : undefined
  const now = Date.now() / 1000
  const openWindow = by ? deadline && deadline.expiry > now
    : windowEnd && usable(windowEnd, d, BigInt(Math.floor(now)), 0n)
  const ok =
    (!dated || openWindow) &&
    validMinimum &&
    a >= floor &&
    a > 0n &&
    c > 0n &&
    r > 0 &&
    r <= 10000 &&
    Number.isInteger(d) &&
    d > 0 &&
    d <= 365
  const valid =
    (!principal || a > 0n) &&
    (!security || c > 0n) &&
    (!apr || (r > 0 && r <= 10000)) &&
    Number.isInteger(d) &&
    d >= 0 &&
    d <= 365
  useLayoutEffect(() => {
    const posting = !find && !auto && valid && a > 0n && r > 0 && validMinimum && a >= floor
    setBudget({
      apr: valid && !lend ? r : 0, amount: valid && !lend ? a : 0n,
      mode: auto ? 'auto' : find ? 'find' : 'post',
      draft: posting ? {amount: a, minimum: partial ? minimum : a, rate: r} : undefined,
    })
  }, [r, a, valid, lend, setBudget, auto, find, validMinimum, floor, minimum, partial])
  const query = {
    lend,
    pair: pair.id,
    account,
    amount: a,
    collateral: c,
    apr: r,
    days: d || (lend ? Infinity : 0),
  }
  const directPlan =
    find && !lend && valid && account && a && access.data?.fee
      ? allocate(orders, query, now, access.data.fee, preference)
      : undefined
  const {list, reasons, checked, skipped} = directSearch(find && valid ? orders : [], query, now)
  const hasSnapshot = !!snapshot.stamp || checked > 0
  const canEstimate = (access.data?.fee?.length ?? 0) >= 3
  const smaller = find && valid && !list.length ? smallerLoan(orders, query, now) : undefined
  const nearby = !lend && valid && find && !list.length ? alternatives(orders, query, now) : []
  return (
    <aside className="panel ticket">
      <div className="switch">
        {[true, false].map((l) => (
          <button
            key={String(l)}
            aria-pressed={lend === l}
            onClick={() => {
              if (l !== lend) {
                amount('')
                lock('')
                rate('')
                automate(l)
                minimize('')
                mode(!l)
                set(l)
              }
            }}
          >
            {t(l ? 'Lend' : 'Borrow')}
          </button>
        ))}
      </div>
      {lend && network.id===84532 && <a className="privateEntry" href={'#/portfolio/private/'+pair.id}>Lend privately to one wallet →</a>}
      <PairAccess key={pair.id + account} state={access} account={account} connect={connect} />
      <div className="switch section">
        {[true, false].map((x) => (
          <button
            key={String(x)}
            aria-pressed={!auto && x === find}
            onClick={() => {
              automate(false)
              mode(x)
            }}
          >
            {m(x ? 'find' : lend ? 'once' : 'set')}
          </button>
        ))}
        {lend && (
          <button aria-pressed={auto} onClick={() => automate(true)}>
            Auto-lend
          </button>
        )}
      </div>
      {auto ? (
        account ? (
          <MarketAuto
            ready={access.ready}
            key={account}
            account={account}
            pair={pair}
            date={date}
            setDate={setDate}
          />
        ) : (
          <>
            <p>One balance can fund multiple requests up to your deadline.</p>
            <button className="primary" onClick={connect}>
              <WalletAction fallback={t('Connect wallet')} />
            </button>
          </>
        )
      ) : (
        <>
          <h2>
            {m(find ? (lend ? 'findBorrower' : 'findLender') : lend ? 'newLend' : 'newBorrow')}<Help topic={lend ? 'lending/offers' : 'borrowing/routes'}/>
          </h2>
          {(pair.pledge === 'WETH' || pair.coin === 'WETH') && (
            <small>WETH is the configured wrapped asset on {network.name}. Mock mWETH is a separate token.</small>
          )}
          {draft && !lend && !find && (
            <p role="status">
              New draft from expired request #{draft.id}. Only the remaining amount was copied. Check your balance
              and choose new terms. Cancel the old order separately to release any locked funds.
            </p>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (find) return
              if (!account) connect()
              else if (ok && access.ready)
                review({
                  pair,
                  lend,
                  amount: a,
                  collateral: c,
                  rate: r,
                  days: d,
                  limit: true,
                  schedule: windowEnd,
                  deadline,
                  minimum: partial ? minimum : undefined,
                })
            }}
          >
            {!lend && !find && (
              <div className="timingChoice">
                <strong>{m('timing')}<Help topic="borrowing/timing" /></strong>
                <div className="switch" role="group" aria-label={m('timing')} aria-describedby={timingId}>
                {['Due by','Due on','Fixed term'].map(label=>
                  <button key={label} type="button" aria-pressed={termMode===label}
                    onClick={()=>setTermMode(label)}>{txText(label)}</button>)}
                </div>
                <small id={timingId} aria-live="polite">
                  {m(by ? 'by' : dated ? 'on' : 'fixed')}
                </small>
              </div>
            )}
            {!lend && valid && find && !list.length && orders.length > 0 && (
              <details className="dateOffers">
                <summary>{msg('dates')}</summary>
                <small>{msg('dateNote')}</small>
                {nearby.map((row) => (
                  <button type="button" key={row.days} onClick={() => setDate(utcDate(Date.now(), row.days))}>
                    <span>
                      <bdi dir="ltr">{utcDate(Date.now(), row.days)}</bdi> · {durationLabel(language,row.days)}
                    </span>
                    <strong>{msg('lowest')} · <bdi dir="ltr">{row.best / 100}%</bdi></strong>
                    <small>
                      <bdi dir="ltr">{approx(row.total)} {pair.coin}</bdi>
                    </small>
                  </button>
                ))}
                {!nearby.length && <p>{msg(hasSnapshot ? 'none' : 'missing')}</p>}
              </details>
            )}
            <EndDate
              optional={find}
              topic={find ? 'markets/search-term' : lend ? 'lending/loan-term' : 'borrowing/timing'}
              showHelp={find || lend}
              date={date}
              setDate={setDate}
              label={
                find
                  ? lend
                    ? m('due')
                    : m('until')
                  : dated
                    ? txText(termMode)
                    : m(lend ? 'maxTerm' : 'target')
              }
            />
            {Number.isInteger(d) && <button type="button" className="compareTerm" onClick={compareTerm}>
              <span>{m(lend ? 'compareRequests' : 'compareFunding')}{d > 0 && ' · '+(language === 'en' ? d+'d' : durationLabel(language, d))} <ArrowRight aria-hidden /></span>
              {d > 0 && snapshot.stamp && <small>{compactBalance(snapshot.total)} {pair.coin} · {m('termOnly')}</small>}
            </button>}
            <label>
              {m(lend ? find ? 'upTo' : 'toLend' : 'toBorrow')}
              <span className="input">
                <input
                  inputMode="decimal"
                  placeholder="0.00"
                  value={principal}
                  onChange={(e) => amount(e.target.value)}
                />
                <Token coin={pair.coin} />
                {pair.coin}
              </span>
            </label>
            {!find && !!floor && (
              <small>
                {m('minOrder')} · <bdi dir="ltr">{exact(floor)} {pair.coin}</bdi>
              </small>
            )}
            {lend && access.data && (
              <Slider
                label={pair.coin + ' · ' + txText('Wallet balance')}
                value={principal}
                set={amount}
                min={!find && floor ? floor : 1n}
                max={access.data.coin}
              />
            )}
            <label>
              {find ? m(lend ? 'minCollateral' : 'maxCollateral')
                : lend ? m('required') : txText('Collateral to lock')}
              <span className="input">
                <input
                  inputMode="decimal"
                  placeholder="0.00"
                  value={security}
                  onChange={(e) => lock(e.target.value)}
                />
                <Token coin={pair.pledge} />
                {pair.pledge}
              </span>
            </label>
            {!lend && access.data && (
              <Slider
                label={pair.pledge + ' · ' + txText('Wallet balance')}
                value={security}
                set={lock}
                max={access.data.pledge}
              />
            )}
            {!pair.collectible && <DraftRisk key={[account,pair.id,lend,find].join(":")} account={account} pair={pair} lend={lend} a={a} c={c} find={find} setLoan={amount} setPledge={lock}/>}
            <div className="rateLimit">
              <label htmlFor={aprId}>{lend ? m('minRate') : txText('Maximum APR')}</label><Help topic="markets/interest" />
              <span className="input">
                <input id={aprId} inputMode="decimal" placeholder="0.00" value={apr} onChange={(e) => rate(e.target.value)} />
                %
              </span>
            </div>
            <Slider label={m('rate')} value={apr} set={rate} max={10000n} unit="%" />
            {find ? (
              <>
                {!lend && (
                  <details className="routingOptions">
                    <summary>{msg('routing')} · {msg(preference)}</summary>
                    <div className="routeChoices" role="group" aria-label={msg('routing')}>
                      {(['balanced', 'cost', 'fewest'] as const).map(value => (
                        <button type="button" key={value} aria-pressed={value === preference}
                          onClick={() => prefer(value)}>{msg(value)}</button>
                      ))}
                    </div>
                    <small>{msg('compare')}</small>
                    <p aria-live="polite">{msg(preferenceNotes[preference])}</p>
                  </details>
                )}
                {!lend &&
                  valid &&
                  a > 0n &&
                  account &&
                  hasSnapshot && (canEstimate ? (
                    <Allocation pair={pair} plan={directPlan} review={review} />
                  ) : (
                    <small>
                      {msg(access.data || access.failed ? 'noFees' : 'checking')}
                    </small>
                  ))}
                {!lend && account && (
                  <InstantBorrow
                    key={account + pair.id}
                    access={access.data}
                    ready={access.ready && valid}
                    terms={{ pair, days: d, amount: a, collateral: c, apr: r, orders, preference }}
                    directPlan={directPlan}
                    review={review}
                  />
                )}
                {!valid ? <p role="alert">{msg('invalid')}</p> :
                  !hasSnapshot ? <p role="status">{msg('missing')}</p> : (
                  <section className="directResults">
                    <div className="between" role="status">
                      <strong>{msg(lend ? 'requests' : 'offers')}</strong>
                      <bdi dir="ltr">{list.length}</bdi>
                    </div>
                    <small>{msg('checked')} · {checked}{snapshot.stamp && <> · <bdi dir="ltr">{snapshot.stamp}</bdi></>}</small>
                    {list.length ? <p>{msg(lend ? 'requestNote' : 'offerNote')}</p> : <p>{msg('none')}</p>}
                    {skipped > 0 && (
                      <details className="orderDifferences">
                        <summary>{msg('differences')} · {skipped}</summary>
                        <small>{msg(lend ? 'differenceRequests' : 'differenceOffers')}</small>
                        <dl>
                          {[...reasons].map(([reason, count]) => (
                            <div key={reason}><dt>{msg(differenceLabels[reason])}</dt><dd>{count}</dd></div>
                          ))}
                        </dl>
                        {(principal || security || apr || date) && <button type="button" onClick={() => {
                          amount('')
                          lock('')
                          rate('')
                          setDate('')
                        }}>{msg('clear')}</button>}
                      </details>
                    )}
                    {smaller && (
                      <div className="match">
                        <strong><bdi dir="ltr">{exact(smaller.direct)} {pair.coin} · {smaller.rate / 100}% APR</bdi> · {durationLabel(language, smaller.days)}</strong>
                        <small><Lender address={smaller.owner}/></small>
                        <dl>
                          <div><dt>{msg('shortfall')}</dt><dd><bdi dir="ltr">{exact(a - smaller.direct)} {pair.coin}</bdi></dd></div>
                          <div><dt>{txText('Collateral')}</dt><dd><bdi dir="ltr">{exact(smaller.collateral)} {pair.pledge}</bdi></dd></div>
                        </dl>
                        <button type="button" onClick={() => review(direct(pair, smaller))}>{msg('smaller')}</button>
                      </div>
                    )}
                    {!list.length && <button type="button" onClick={() => mode(false)}>{msg(smaller ? 'original' : 'post')}</button>}
                    {!lend && d > 0 && <small>{msg('auto')}</small>}
                    <Pages
                      key={[principal, security, apr, date, lend].join('/')}
                      rows={list}
                      size={4}
                      render={(rows) =>
                        rows.map((q) => (
                          <div className="match" key={q.id}>
                            <div className="between">
                              <b>
                                <bdi dir="ltr">{q.rate / 100}% APR</bdi> · {durationLabel(language, q.days)}
                                {q.dueBy && <small>{txText('Due by')} <bdi dir="ltr">{utcStamp(q.dueBy)}</bdi></small>}
                              </b>
                              <button type="button" onClick={() => review(direct(pair, q))}>
                                {msg('review')} <bdi dir="ltr">#{q.id}</bdi>
                              </button>
                            </div>
                            {!lend && <small><Lender address={q.owner}/></small>}
                            <bdi dir="ltr">{exact(q.direct)} {pair.coin}</bdi> · {txText('Collateral')} <bdi dir="ltr">{exact(q.collateral)} {pair.pledge}</bdi>
                          </div>
                        ))
                      }
                    />
                  </section>
                )}
              </>
            ) : (
              <>
                {by ? (
                  <div className="dueWindow">
                    {deadline && openWindow && d > 0 ? <small>
                      {txText('Funding closes')} <bdi dir="ltr">{utcStamp(deadline.expiry)}</bdi> · {txText('Term now')} {durationLabel(language, d)}
                      {d > 1 && ' · ' + txText('After midnight UTC') + ' ' + durationLabel(language, d - 1)}
                    </small> : <small role="status">{txText('Choose a date with at least one whole day left.')}</small>}
                  </div>
                ) : dated ? (
                  <div className="dueWindow">
                    <label>
                      {m('earlier')}
                      <span className="input">
                        <input type="time" value={before} onChange={(e) => cutoff(e.target.value)} />
                      </span>
                    </label>
                    {openWindow && windowEnd ? (
                      <div className="fundingWindow">
                        <dl>
                          <dt>{txText('Funding closes')}</dt>
                          <dd>
                            <time dir="ltr" dateTime={new Date(Number(windowEnd.cutoff) * 1000).toISOString()}>
                              {utcStamp(Number(windowEnd.cutoff))}
                            </time>
                          </dd>
                          <dt>{m('localTime')}</dt>
                          <dd>{localCutoff(language, windowEnd.cutoff)}</dd>
                          <dt>{m('left')}</dt>
                          <dd>≈ {timeRemaining(language, Number(windowEnd.cutoff) - now)}</dd>
                        </dl>
                        <small><bdi dir="ltr">{date}</bdi> · {m('atFunding')}</small>
                      </div>
                    ) : date ? (
                      <small role="alert">{m('invalidCutoff')}</small>
                    ) : (
                      <small role="status">{rule('Choose a date in the next 365 days.')}</small>
                    )}
                  </div>
                ) : (
                  <p>
                    {d > 0 && d <= 365
                      ? <>{m('fromFunding')} · {durationLabel(language, d)}. {m('later')}</>
                      : rule('Choose a date in the next 365 days.')}{' '}
                    {lend && advanced('shorter')}
                  </p>
                )}
                <div className="summary between">
                  <span>{m('interestLimit')}</span>
                  <bdi dir="ltr"><b>{ok ? approx((a * BigInt(r * d)) / 3650000n) + ' ' + pair.coin : '—'}</b></bdi>
                </div>
                <div className="fillChoice">
                  <div className="between"><label className="check">
                    <input
                      type="checkbox"
                      checked={split}
                      disabled={!access.data?.split}
                      onChange={(e) => toggle(e.target.checked)}
                    />{' '}
                    {m('allowPart')}{access.data?.split && allow && <small>{m('preset')}</small>}
                  </label><Help topic="markets/terms"/></div>
                  {split && a > 0n && (
                    <>
                      <label>
                        {rule('Minimum per loan')}
                        <span className="input">
                          <input
                            inputMode="decimal"
                            value={custom}
                            placeholder={exact(suggestedFill(a, floor))}
                            onChange={(e) => minimize(e.target.value)}
                          />
                          {pair.coin}
                        </span>
                      </label>
                      <Slider
                        label={txText('Minimum per fill')}
                        min={floor || 1n}
                        max={a}
                        value={custom || exact(minimum)}
                        set={minimize}
                      />
                      {!validMinimum ? (
                        <small role="alert">
                          {m('invalidMin')}
                        </small>
                      ) : partial ? (
                        <small>
                          {txText('Minimum per fill')} · <bdi dir="ltr">{exact(minimum)} {pair.coin}</bdi>.{' '}
                          {m(lend ? 'partLend' : 'partBorrow')}
                        </small>
                      ) : (
                        <small>{m('entire')}</small>
                      )}
                    </>
                  )}
                  {partial && validMinimum && valid && a >= floor && r > 0 && d > 0 && snapshot.stamp && (
                    <small className="fillOverlap">
                      {m('fit')} · {m('wholeSize')} {snapshot.whole} · {m('smaller')} {snapshot.fits}.
                      {snapshot.unchecked > 0 && ' '+m('unchecked')+' · '+snapshot.unchecked}
                      {' '}{m('limits')}
                    </small>
                  )}
                  {!split && (
                    <small>
                      {access.data?.split === undefined && allow ? m('unknownSplit') : m('fullOnly')}
                      {access.data?.split === false && ' ' + rule('Partial fills are off.')}
                    </small>
                  )}
                  <small>
                    {txText(by ? 'Funding ends one day before the deadline' : dated ? 'Funding today only' : 'Open for 7 days')} · {txText('Partial repayments')} · {txText('Interest for time used')}
                  </small>
                </div>
                <button className="primary" disabled={!!account && (!access.ready || !ok)}>
                  {!account ? <WalletAction fallback={t('Connect wallet')} /> : txText(lend ? 'Review offer' : 'Review request')}
                  <ArrowRight />
                </button>
              </>
            )}{' '}
          </form>
        </>
      )}
    </aside>
  )
}

export function direct(pair: Pair, q: Quote): Trade {
  return { pair, lend: !q.lender, amount: q.direct, collateral: q.collateral, rate: q.rate, days: q.days, take: q }
}
