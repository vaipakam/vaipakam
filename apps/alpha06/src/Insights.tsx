import { alertChanges } from './rules.ts'
import { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { CircleCheck, CalendarClock, CircleAlert, ArrowRight } from 'lucide-react'
import { exact, compactBalance, names, pct, type Feed } from './model.ts'
import { deadline, health, upcoming, outstanding } from './planning.ts'
import type { Holding, HeldOffer, inventory } from './protocol.ts'
import { Pages } from './ui.tsx'
type Snapshot = Awaited<ReturnType<typeof inventory>>
const date = (at: bigint) => new Date(Number(at) * 1000).toLocaleString()
export function Alerts({
  items,
  feed,
  account,
  visible,
  badge,
  select,
}: {
  items: Snapshot
  feed?: Feed
  account: string
  visible: boolean
  badge: HTMLSpanElement | null
  select: (item: Holding | HeldOffer) => void
}) {
  const messages: {
    title: string
    detail: string
    icon: typeof CircleCheck
    text: string
    target?: Holding | HeldOffer
    key: string
  }[] = []
  const store = 'alpha06:alerts:' + account.toLowerCase()
  const [enabled, enable] = useState(() => {
    try {
      return localStorage.getItem(store) === 'on' && Notification.permission === 'granted'
    } catch {
      return false
    }
  })
  const [notice, report] = useState('')
  async function toggle() {
    try {
      if (enabled) {
        localStorage.removeItem(store)
        enable(false)
        return
      }
      if (!('Notification' in window) || (await Notification.requestPermission()) !== 'granted') throw Error()
      localStorage.setItem(store, 'on')
      enable(true)
      report('')
    } catch {
      report('Browser alerts unavailable. Check site permissions.')
    }
  }
  useEffect(() => {
    if (!enabled) return
    try {
      if (localStorage.getItem(store) !== 'on') return
      const old: string[] = JSON.parse(localStorage.getItem(store + ':seen') || '[]')
      const keys = messages.map((m) => m.key)
      const changes = alertChanges(old, keys, !!feed)
      if (!changes.notify) {
        localStorage.setItem(store + ':seen', JSON.stringify(changes.keys))
        return
      }
      const notification = new Notification('Vaipakam', {
        body: 'New portfolio alerts. Open your portfolio to review.',
        tag: 'vaipakam',
      })
      notification.onclick = () => {
        window.focus()
        window.location.hash = '/activity/alerts'
        notification.close()
      }
      localStorage.setItem(store + ':seen', JSON.stringify(changes.keys))
    } catch {
      enable(false)
      report('Browser alerts unavailable on this device.')
    }
  })
  for (const l of items.loans) {
    const add = (text: string, reason = text, at?: bigint) =>
      messages.push({
        title: text,
        detail: 'Loan #' + l.id + (at ? ' · ' + date(at) : ''),
        icon: at ? CalendarClock : CircleAlert,
        target: l,
        key: l.id + '-' + l.borrower + '-' + reason,
        text: 'Loan #' + l.id + ' · ' + text + (at ? ' · ' + date(at) : ''),
      })
    if (l.pending === undefined) add('Claim status unavailable')
    if (l.pending) add('Claim pending · check settlement')
    if (!outstanding(l.status)) continue
    if (l.status === 4) add('Fallback pending · debt remains open. Check full repayment now.')
    if (l.checkpoint === undefined) add('Interest checkpoint unavailable')
    if (!l.due && l.checkpoint) add('Maturity unavailable')
    if (l.hf === undefined || l.hf < 12n * 10n ** 17n)
      add(health(l.hf), l.hf === undefined ? 'unknown' : l.hf < 10n ** 18n ? 'critical' : 'low')
    const at = upcoming(l),
      notice = deadline(at, items.time)
    if (notice) add(notice, notice + (at ? ' · ' + date(at) : ''), at)
    if (!l.borrower && l.held === undefined) add('Payment status unavailable')
    if (!l.borrower && l.held) add(l.collect ? 'Payment ready to collect' : 'Payment held')
  }
  for (const o of items.orders)
    if (o.expired)
      messages.push({
        title: 'Order expired',
        detail: 'Order #' + o.id + ' · Review cancellation',
        icon: CalendarClock,
        target: o,
        key: 'expired' + o.id,
        text: 'Order #' + o.id + ' expired · review cancellation',
      })
  const recent =
    feed?.loans.filter(
      (l) =>
        [l.lender, l.borrower].some((a) => a?.toLowerCase() === account.toLowerCase()) &&
        l.startTime > Number(items.time) - 86400 &&
        l.startTime <= Number(items.time),
    ) ?? []
  for (const l of recent)
    messages.push({
      title: 'Order matched',
      detail: 'Loan #' + l.loanId + ' opened · ' + l.pair + ' · ' + date(BigInt(l.startTime)),
      icon: CircleCheck,
      key: 'match' + l.loanId,
      target: items.loans.find((x) => String(x.id) === String(l.loanId)),
      text: 'Order matched · Loan #' + l.loanId + ' opened · ' + l.pair + ' · ' + date(BigInt(l.startTime)),
    })
  return (
    <>
      {badge &&
        messages.length > 0 &&
        createPortal(<span className="bellBadge">{messages.length > 99 ? '99+' : messages.length}</span>, badge)}
      {visible && (
        <section className="panel portfolioPanel inbox" aria-label="Wallet alerts">
          {!feed && <p className="alertNote">New loan alerts unavailable.</p>}
          {!messages.length && <p className="alertNote">No current alerts.</p>}
          <Pages
            rows={messages}
            size={5}
            render={(page) =>
              page.map((m) => (
                <div className="alertRow" key={m.key}>
                  <m.icon aria-hidden size={19} className={m.icon === CircleCheck ? 'matched' : 'attention'} />
                  <div>
                    <strong>{m.title}</strong>
                    <span>{m.detail}</span>
                  </div>
                  {m.target && (
                    <button aria-label={'Review ' + m.text} onClick={() => select(m.target!)}>
                      Review <ArrowRight aria-hidden size={14} />
                    </button>
                  )}
                </div>
              ))
            }
          />
          <div className="alertSettings">
            <div>
              <strong>Browser alerts</strong>
              <span>Only while connected with this tab visible. Amounts and wallet details stay hidden.</span>
            </div>
            <button role="switch" aria-label="Browser alerts" aria-checked={enabled} onClick={toggle}>
              <span />
            </button>
          </div>
          {notice && (
            <p className="alertNote" role="status">
              {notice}
            </p>
          )}
          <div className="alertMeta">
            <span>Updated {date(items.time)}</span>
            <span>New loans · Last 24 hours, up to 200 indexed loans</span>
          </div>
        </section>
      )}
    </>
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
