import { RouteList } from './RouteList.tsx'
import { useTransactionText } from './transactionContext.ts'
import { useContext, useState } from 'react'
import { DisplayLanguage } from './displayContext.ts'
import { matchText } from './matchText.ts'
import { durationLabel } from './calendar.ts'
import { Help } from './help/Guide.tsx'
import { Lender } from './LoanParts.tsx'
import type { Pair } from './model.ts'
import { exact, pct, units, number } from './model.ts'
import { allocate, routeStep, tripleLimit } from './routing.ts'
import type { Trade } from './protocol.ts'
function estimate(value: bigint) {
  const rounded = number(units(value))
  return rounded.replaceAll(',', '') === exact(value) ? rounded : '≈ ' + rounded
}
export function Allocation({
  pair,
  plan,
  review,
  summarized = false,
}: {
  pair: Pair
  summarized?: boolean
  plan: NonNullable<ReturnType<typeof allocate>>['options'][number] | undefined
  review: (trade: Trade) => void
}) {
  const language = useContext(DisplayLanguage)
  const msg = matchText(language)
  const tx = useTransactionText()
  const searchLimit = <small>{msg('searchLimit')} · {tripleLimit}</small>
  if (!plan) return (
    <section className="match allocation">
      <strong>{msg('noRoute')}</strong>
      {searchLimit}
    </section>
  )
  const coin = ' ' + pair.coin
  return (
    <section className="match allocation">
      {!summarized && <>
        <strong>{msg('direct')} · {plan.orders.length}</strong>
        <div>{tx('Weighted APR')} · <bdi dir="ltr">{pct(plan.apr)}</bdi><Help topic="borrowing/weighted"/></div>
      </>}
      <small>{msg('routing')} · {msg(plan.preference)}{summarized && <Help topic="borrowing/weighted"/>}</small>
      {plan.limited && searchLimit}
      <dl>
        {[
          [tx('Borrow'), exact(plan.amount) + coin],
          [msg('net'), exact(plan.amount - plan.fee) + coin],
          [tx('Lock'), exact(plan.collateral) + ' ' + pair.pledge],
          [tx('Opening fees'), exact(plan.fee) + coin],
          [tx('Interest'), estimate(plan.interest) + coin],
          [tx('Total cost'), estimate(plan.cost) + coin],
        ].map(([k, v]) => (
          <div className="between" key={k}>
            <dt>{k}</dt>
            <dd><bdi dir="ltr">{v}</bdi></dd>
          </div>
        ))}
      </dl>
      <small>{msg('estimate')}</small>
      {plan.legs.map(({ o, interest, fee }) => (
        <div key={o.id} className="leg">
          <strong><bdi dir="ltr">#{o.id} · {exact(o.direct) + coin} · {pct(o.rate)} APR</bdi></strong>
          <small><Lender address={o.owner}/> · {durationLabel(language, o.days)}</small>
          <small>{tx('Collateral')} · <bdi dir="ltr">{exact(o.collateral)} {pair.pledge}</bdi></small>
          <small>{tx('Opening fee')} · <bdi dir="ltr">{exact(fee) + coin}</bdi></small>
          <small>{tx('Interest')} · <bdi dir="ltr">{estimate(interest) + coin}</bdi></small>
        </div>
      ))}
      {plan.orders.length > 1 && (
        <>
          <p>{plan.orders.length === 3 && msg('gas')+' '}{msg('atomic')}</p>
          <button
            type="button"
            className="primary"
            onClick={() =>
              review({
                ...routeStep(pair, plan.orders, 0),
                route: { orders: plan.orders, index: 0, atomic: true },
              })
            }
          >
            {msg('together')}
          </button>
          <p>{msg('separate')}</p>
        </>
      )}
      <button type="button" onClick={() => review(routeStep(pair, plan.orders, 0))}>
        {msg(plan.orders.length > 1 ? 'apart' : 'single')}
      </button>
    </section>
  )
}

// Direct comparisons also work when instant execution is unavailable.
export function DirectOptions({pair, plan, review}: {
  pair: Pair; plan: ReturnType<typeof allocate>; review: (trade:Trade) => void
}) {
  const msg = matchText(useContext(DisplayLanguage))
  const [choice, pick] = useState('')
  if (!plan || plan.options.length < 2) return <Allocation pair={pair} plan={plan} review={review}/>
  const rows = plan.options.map(option => ({
    ...option, id: option.preference + ':' + option.orders.map(o=>o.id).join('-'),
    count: option.orders.length, label: msg('direct'),
  }))
  const selected = rows.find(row=>row.id === choice) ?? rows[0]
  return <>
    <RouteList rows={rows} active={selected.id} select={pick} pair={pair}/>
    <Allocation pair={pair} plan={selected} review={review}/>
  </>
}
