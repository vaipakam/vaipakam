import type { Pair } from './model.ts'
import { exact, pct, short, units, number } from './model.ts'
import { allocate, routeStep } from './routing.ts'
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
        No exact combination found. We check single offers and combinations of two or three among the first 80 eligible
        offers by APR. Set a rate to request partial matching.
      </small>
    )
  const coin = ' ' + pair.coin
  return (
    <section className="match allocation">
      <b>
        {plan.orders.length === 1 ? 'Single offer' : plan.orders.length + ' loans'} · {pct(plan.apr)} weighted APR
      </b>
      <p>
        Lowest estimated cost found for up to three direct loans.{' '}
        {plan.limited && 'Combinations use the first 80 eligible offers by APR.'}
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
        Assumes repayment at maturity and list fees before discounts. Gas excluded. Rates are weighted by principal.
        Each term starts when funded.
      </small>
      {plan.legs.map(({ o, interest, fee }) => (
        <div key={o.id} className="leg">
          <b>
            #{o.id} · {exact(o.direct) + coin} at {pct(o.rate)}
          </b>
          <small>
            {short(o.owner)} · {o.days} days · {exact(o.collateral)} {pair.pledge} collateral
          </small>
          <small>
            Fee {exact(fee)} · Interest {estimate(interest) + coin}
          </small>
        </div>
      ))}
      {plan.orders.length > 1 && (
        <>
          <p>
            All or nothing opens every loan in one transaction. Each loan still has its own signature and repayment.
          </p>
          <button
            type="button"
            className="primary"
            onClick={() =>
              review({ ...routeStep(pair, plan.orders, 0), route: { orders: plan.orders, index: 0, atomic: true } })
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
