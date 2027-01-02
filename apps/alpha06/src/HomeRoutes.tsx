import { usePendingInstant } from './usePendingInstant.ts'
import { Allocation, DirectOptions } from './Allocation.tsx'
import { Combination, Requests, type Lookup } from './Combination.tsx'
import { InstantBorrow } from './Instant.tsx'
import type { AccessSnapshot } from './protocol.ts'
import { allocate } from './routing.ts'

export default function HomeRoutes(props: Lookup & { access?: AccessSnapshot; ready: boolean }) {
  const { query, rows, now, pair, review, access, ready } = props
  const pending = usePendingInstant(access?.account)
  if (query.lend) return ready ? <Requests {...props} /> : null
  const plan = !pending && ready && access?.fee ? allocate(rows, query, now, access.fee) : undefined
  const { days, amount, collateral, apr } = query
  return <>
    {plan && plan.options.length > 1 ? <DirectOptions pair={pair} plan={plan} review={review}/> : plan && plan.orders.length > 1 && (
      <Combination pair={pair} plan={plan}>
        <Allocation summarized pair={pair} plan={plan} review={review} />
      </Combination>
    )}
    <InstantBorrow access={ready || pending ? access : undefined} ready={ready}
      terms={{pair, days, amount, collateral, apr, orders: rows, preference:'cost'}}
      directPlan={plan} review={review} />
  </>
}
