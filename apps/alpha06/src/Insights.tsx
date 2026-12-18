import { Bell } from 'lucide-react'
import { exact, compactBalance, names, pct, type Feed } from './model.ts'
import { deadline, health, upcoming, outstanding } from './planning.ts'
import type { Holding, inventory } from './protocol.ts'
import { Pages } from './ui.tsx'
type Snapshot = Awaited<ReturnType<typeof inventory>>
const date = (at: bigint) => new Date(Number(at) * 1000).toLocaleString()
export function Alerts({
  items,
  feed,
  account,
  compact,
}: {
  items: Snapshot
  feed?: Feed
  account: string
  compact: boolean
}) {
  const messages: string[] = []
  for (const l of items.loans) {
    const add = (text: string) => messages.push('Loan #' + l.id + ' · ' + text)
    if (l.pending === undefined) add('Claim status unavailable')
    if (l.pending) add('Claim pending · check settlement')
    if (!outstanding(l.status)) continue
    if (l.status === 4) add('Fallback pending · debt remains open. Check full repayment now.')
    if (l.checkpoint === undefined) add('Interest checkpoint unavailable')
    if (!l.due && l.checkpoint) add('Maturity unavailable')
    if (l.hf === undefined || l.hf < 12n * 10n ** 17n) add(health(l.hf))
    const at = upcoming(l),
      notice = deadline(at, items.time)
    if (notice) add(notice + (at ? ' · ' + date(at) : ''))
    if (!l.borrower && l.held === undefined) add('Payment status unavailable')
    if (!l.borrower && l.held) add(l.collect ? 'Payment ready to collect' : 'Payment held')
  }
  for (const o of items.orders) if (o.expired) messages.push('Order #' + o.id + ' expired · review cancellation')
  const recent =
    feed?.loans.filter(
      (l) =>
        [l.lender, l.borrower].some((a) => a?.toLowerCase() === account.toLowerCase()) &&
        l.startTime > Number(items.time) - 86400 &&
        l.startTime <= Number(items.time),
    ) ?? []
  for (const l of recent)
    messages.push('Order matched · Loan #' + l.loanId + ' opened · ' + l.pair + ' · ' + date(BigInt(l.startTime)))
  if (compact)
    return messages.length ? (
      <a role="status" className="alerts between" href="#/portfolio">
        <Bell />
        {messages.length} portfolio alerts · {messages[0]} · {date(items.time)} →
      </a>
    ) : null
  return (
    <details className="alerts" open={!!messages.length}>
      <summary>
        <Bell /> Alerts · {messages.length}
      </summary>
      <p>
        Wallet snapshot · {date(items.time)}. New loans cover the last day within the latest 200 indexed loans. Alerts
        update while connected here.
      </p>
      {!feed && <p>New loan alerts unavailable.</p>}
      <Pages rows={messages} size={5} render={(page) => page.map((m) => <p key={m}>{m}</p>)} />
    </details>
  )
}
export function Insights({ items }: { items: Snapshot }) {
  const active = items.loans.filter((l) => outstanding(l.status))
  if (!active.length) return null
  return (
    <>
      <h2 className="section">Open loans</h2>
      <p>
        At {date(items.time)} · Gross interest follows the current lender position before fees. Borrowing cost shows the
        amount above principal to repay now. These figures exclude past payments.
      </p>
      <section className="funds">
        {names.flatMap((coin) => {
          const rows = active.filter((l) => l.pair.coin === coin)
          if (!rows.length) return []
          const sum = (side: boolean, cost: boolean) => {
            let total = 0n
            for (const r of rows.filter((r) => r.borrower === side)) {
              const value = !cost
                ? r.principal
                : side
                  ? r.payoff !== undefined && r.payoff >= r.principal
                    ? r.payoff - r.principal
                    : undefined
                  : r.gross
              if (value === undefined) return 'Unavailable'
              total += value
            }
            return compactBalance(total)
          }
          return (
            <div key={coin} className="panel pad">
              <strong>{coin}</strong>
              <dl>
                {['Lent', 'Gross interest earned', 'Borrowed', 'Borrowing cost now'].map((label, i) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{sum(i >= 2, i % 2 === 1)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )
        })}
      </section>
      <p>
        Health below 1 can trigger liquidation. We flag values below 1.2 for early attention. Partial liquidation and
        other protocol rules may apply above 1. Check deadlines even when prices are unavailable.
      </p>
    </>
  )
}
export function Health({ l }: { l: Holding }) {
  if (!outstanding(l.status)) return null
  return (
    <div className="loanInfo">
      {l.status === 4 && (
        <>
          <b>Fallback pending · debt remains open</b>
          <span>
            Full cure quote · {l.payoff === undefined ? 'Unavailable' : exact(l.payoff) + ' ' + l.pair.coin} · In-kind
            settlement date · {l.fallbackEnd ? date(l.fallbackEnd) : 'Unavailable'}
          </span>
        </>
      )}
      {l.checkpoint === undefined && <span>Interest checkpoint unavailable</span>}
      <b>
        {health(l.hf)} {l.hf !== undefined && '· ' + compactBalance(l.hf)}
      </b>
      <span>
        Loan to value · {l.ltv === undefined ? 'Unavailable' : pct(Number(l.ltv))} · Liquidation threshold{' '}
        {l.threshold ? pct(l.threshold) : 'unavailable'}
      </span>
      <span>
        {exact(l.principal)} {l.pair.coin} at {pct(l.rate)} APR · {exact(l.collateral)} {l.pair.pledge} collateral
      </span>
      <span>
        Maturity · {l.due ? date(l.due) : 'Unavailable'}
        {l.checkpoint ? ' · Interest checkpoint ' + date(l.checkpoint) : ''}
      </span>
    </div>
  )
}
