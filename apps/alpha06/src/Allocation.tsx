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
}: {
  pair: Pair
  plan: ReturnType<typeof allocate>
  review: (trade: Trade) => void
}) {
  if (!plan)
    return (
      <small>
        No exact direct combination found. We check all eligible single offers and pairs. Three-loan searches use
        up to {tripleLimit} offers ranked by estimated cost per unit. Check instant rates separately for Auto-lend
        and shorter pro-rata terms where available.
      </small>
    )
  const coin = ' ' + pair.coin
  return (
    <section className="match allocation">
      <b>
        {plan.orders.length === 1 ? 'Single offer' : plan.orders.length + ' loans'} · {pct(plan.apr)} weighted APR<Help topic="borrowing/weighted"/>
      </b>
      <p>
        {{ balanced: 'Cost and loan count', cost: 'Lowest estimated cost', fewest: 'Fewest loans' }[plan.preference]} among direct routes checked.{' '}
        {plan.limited && 'Three-loan searches use the ' + tripleLimit + ' lowest estimated costs per unit.'}
      </p>
      <dl>
        {[
          ['Borrow', exact(plan.amount) + coin],
          ['Receive after fees', exact(plan.amount - plan.fee) + coin],
          ['Lock', exact(plan.collateral) + ' ' + pair.pledge],
          ['Opening fees', exact(plan.fee) + coin],
          ['Interest', estimate(plan.interest) + coin],
          ['Total cost', estimate(plan.cost) + coin],
        ].map(([k, v]) => (
          <div className="between" key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <small>
        Assumes repayment at maturity and list fees before discounts. Gas excluded. Rates are weighted by
        principal. Each term starts when funded.
      </small>
      {plan.legs.map(({ o, interest, fee }) => (
        <div key={o.id} className="leg">
          <b>
            #{o.id} · {exact(o.direct) + coin} at {pct(o.rate)}
          </b>
          <small>
            <Lender address={o.owner}/> · {o.days} days · {exact(o.collateral)} {pair.pledge} collateral
          </small>
          <small>
            Fee {exact(fee)} · Interest {estimate(interest) + coin}
          </small>
        </div>
      ))}
      {plan.orders.length > 1 && (
        <>
          <p>
            {plan.orders.length === 3 && 'Three loans may exceed the network gas limit. '}
            All or nothing opens every loan in one transaction. Each loan still needs its own signature. Repay
            together only if the loans belong to one verified borrowing.
          </p>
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
            Review all or nothing
          </button>
          <p>
            Prefer separate transactions? Confirm each loan separately. If you stop or another offer becomes
            unavailable, earlier loans remain open. You may receive less than requested.
          </p>
        </>
      )}
      <button type="button" onClick={() => review(routeStep(pair, plan.orders, 0))}>
        {plan.orders.length > 1 ? 'Review separately' : 'Review loan'}
      </button>
    </section>
  )
}
