import "./routes.css"
import { Help } from './help/Guide.tsx'
import { useContext, useState, type ReactNode } from 'react'
import { DisplayLanguage } from './displayContext.ts'
import { matchText } from './matchText.ts'
import { useTransactionText } from './transactionContext.ts'
import { durationLabel } from './calendar.ts'
import { exact, pct, type Pair, type Quote } from './model.ts'
import { requestBundle, requestLimit, type Search } from './multiLoan.ts'
import type { Trade } from './protocol.ts'
import './combination.css'

export type Lookup = {
  pair: Pair
  rows: Quote[]
  query: Search
  now: number
  review: (trade: Trade) => void
}

export function Combination({ pair, plan, children }: {
  pair: Pair
  plan: { orders: Quote[]; amount: bigint; apr: number }
  children: ReactNode
}) {
  const msg = matchText(useContext(DisplayLanguage))
  const tx = useTransactionText()
  return (
    <details className="combination">
      <summary>
        <strong>{msg('direct')} · {plan.orders.length}</strong>
        <span className="splitTotal">
          <bdi dir="ltr">{exact(plan.amount)} {pair.coin}</bdi>
          <span>{tx('Weighted APR')} <bdi dir="ltr">{pct(plan.apr)}</bdi></span>
        </span>
        <span className="splitBar" aria-hidden>
          {plan.orders.map(o => <span key={o.id} style={{flexGrow:Number(o.direct * 10000n / plan.amount)}} />)}
        </span>
        <span className="splitRates">
          {plan.orders.map(o => <bdi dir="ltr" key={o.id}>{exact(o.direct)} · {pct(o.rate)}</bdi>)}
        </span>
      </summary>
      {children}
    </details>
  )
}

export function Requests({pair, rows, query, now, review}: Lookup) {
  const lang = useContext(DisplayLanguage)
  const msg = matchText(lang)
  const tx = useTransactionText()
  const bundle = requestBundle(rows, query, now)
  const [choice, choose] = useState('')
  if (!bundle) return null
  const id = (orders:Quote[]) => orders.map(o=>o.id).join('-')
  const plan = bundle.options.find(o=>id(o.orders) === choice) ?? bundle
  return (
    <Combination pair={pair} plan={plan}>
      <section className="allocation">
        {bundle.options.length > 1 && <div className="routeList">
          <strong>{tx('Weighted APR')}</strong>
          {bundle.options.map(option => <button key={id(option.orders)} type="button"
            aria-pressed={option === plan} onClick={()=>choose(id(option.orders))}>
            <span>{msg('loanCount')} · {option.orders.length}</span>
            <bdi dir="ltr">{pct(option.apr)}</bdi>
          </button>)}
        </div>}
        <small>{msg('requestHint')} · {requestLimit} <Help topic="lending/offers"/></small>
        {plan.orders.map(o => (
          <div className="leg" key={o.id}>
            <strong><bdi dir="ltr">{exact(o.direct)} {pair.coin} · {pct(o.rate)}</bdi> · {durationLabel(lang,o.days)}</strong>
            <small>{tx('Collateral')} · <bdi dir="ltr">{exact(o.collateral)} {pair.pledge}</bdi></small>
            <button type="button" onClick={() => review({
              pair, lend:true, amount:o.direct, collateral:o.collateral, days:o.days, rate:o.rate, take:o,
            })}>{msg('review')} #{o.id}</button>
          </div>
        ))}
      </section>
    </Combination>
  )
}
