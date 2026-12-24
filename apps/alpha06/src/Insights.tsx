import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { Help } from './help/Guide.tsx'
import {networkId} from './chains.ts'
import { BorrowingCards } from './BorrowingCards.tsx'
import { repaymentDays, reminder, displayTime } from './calendar.ts'
import { stressedHealth } from './rules.ts'
import { walletActions } from './actions.ts'
import { diamond } from './protocol.ts'

import { useContext, useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { ChannelSettings } from './Channels.tsx'
import { CircleCheck, CalendarClock, CircleAlert, ArrowRight } from 'lucide-react'
import { exact, compactBalance, names, pct } from './model.ts'
import { health, outstanding } from './planning.ts'
import type { Holding, HeldOffer, inventory } from './protocol.ts'
import { Pages } from './ui.tsx'
type Snapshot = Awaited<ReturnType<typeof inventory>>
function useDate() {
  const locale = useContext(DisplayLanguage)
  return (at: bigint) => new Date(Number(at) * 1000).toLocaleString(locale)
}
export function Alerts({
  items,
  automate,
  account,
  visible,
  badge,
  select,
}: {
  items: Snapshot
  automate: (l: Holding) => void
  account: string
  visible: boolean
  badge: HTMLSpanElement | null
  select: (item: Holding | HeldOffer) => void
}) {
  const date = useDate()
  const t = useDisplayText()
  const { actions, unknown } = walletActions(items.loans, items.orders, items.time)
  const keys = JSON.stringify(actions.map((a) => a.key))
  const store = (networkId===84532?'alpha06:alerts:':'alpha06:alerts:'+networkId+':') + account.toLowerCase()
  const [enabled, enable] = useState(() => {
    try {
      return localStorage.getItem(store) === 'on' && Notification.permission === 'granted'
    } catch {
      return false
    }
  })
  const [notice, report] = useState('')
  function testAlert() {
    try {
      if (!enabled || Notification.permission !== 'granted') throw Error()
      const test = new Notification('Vaipakam', { body: 'Test alert. Open this notification to verify it.' })
      report('Test requested. Open the notification to confirm receipt.')
      test.onclick = () => {
        test.close()
        report('Test notification opened on this device.')
      }
      test.onerror = () => report('Test failed. Check browser and device permissions.')
    } catch {
      report('Test unavailable. Check browser permissions.')
    }
  }
  async function toggle() {
    try {
      if (enabled) {
        localStorage.removeItem(store)
        localStorage.removeItem(store + ':delivered:' + diamond)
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
    // Retire the old per-wallet inbox. Browser notification preferences remain optional.
    try {
      localStorage.removeItem(store + ':read:' + networkId + ':' + diamond)
      localStorage.removeItem(store + ':seen')
    } catch {
      /* Storage can be disabled. */
    }
  }, [store])
  useEffect(() => {
    if (!enabled) return
    const delivered = store + ':delivered:' + diamond
    try {
      if (localStorage.getItem(store) !== 'on') return
      const previous = new Set<string>(JSON.parse(localStorage.getItem(delivered) || '[]'))
      const active: string[] = JSON.parse(keys)
      if (document.hidden) return
      if (active.some((key) => !previous.has(key))) {
        const notification = new Notification('Vaipakam', {
          body: 'Your wallet needs attention. Open Activity to review.',
          tag: 'vaipakam',
        })
        notification.onclick = () => {
          window.focus()
          window.location.hash = '/activity/alerts'
          notification.close()
        }
      }
      // A partial read does not prove that an action cleared.
      localStorage.setItem(delivered, unknown.length ? JSON.stringify([...new Set([...previous, ...active])]) : keys)
    } catch {
      enable(false)
      report('Browser alerts unavailable on this device.')
    }
  }, [enabled, keys, store, unknown.length, items.time])
  const count = actions.length
  return (
    <>
      {badge &&
        !!(count || unknown.length) &&
        createPortal(
          <span
            className="bellBadge"
            title={
              count + (' ' + t(count === 1 ? 'action' : 'actions')) + (unknown.length ? ' · ' + t('Some checks unavailable') : '')
            }
          >
            {count ? (count > 99 ? '99+' : count) : '!'}
            <span className="bellLabel">{' ' + t(count === 1 ? 'action' : 'actions')}</span>
          </span>,
          badge,
        )}
      {visible && (
        <section className="panel portfolioPanel inbox" aria-label="Wallet actions">
          <div className="inboxToolbar">
            <strong role="status">
              {count
                ? count + (' ' + t(count === 1 ? 'action' : 'actions'))
                : unknown.length
                  ? t('Some checks unavailable')
                  : t('No open wallet actions')}
            </strong>
            <span>Updated {date(items.time)}<Help topic="settings/alerts"/></span>
          </div>
          {unknown.length > 0 && (
            <details className="alertNote">
              <summary>Incomplete checks or held funds ({unknown.length})</summary>
              {unknown.map((text, i) => (
                <p key={i}>{text}</p>
              ))}
              <a href="#/portfolio">Check Portfolio</a>
            </details>
          )}
          <Pages
            rows={actions}
            size={8}
            render={(page) =>
              page.map(({ key, title, priority, at, target, automation, group }) => {
                const loan = 'borrower' in target
                const grouped = group && group.parts.length > 1
                const detail = grouped
                  ? target.pair.id +
                    ' · ' +
                    exact(group.principal) +
                    ' ' +
                    target.pair.coin +
                    ' total principal · Loans ' +
                    group.parts.map((p) => '#' + p.id).join(', ') +
                    ' · Next due #' +
                    target.id +
                    ' · ' +
                    date(group.next)
                  : (loan ? 'Loan' : 'Order') +
                    ' #' +
                    target.id +
                    ' · ' +
                    target.pair.id +
                    ' · ' +
                    ((loan ? target.borrower : !target.lender) ? 'Borrowing' : 'Lending') +
                    (loan && priority === 3 && target.held && target.collect
                      ? ' · ' + compactBalance(target.held) + ' ' + target.pair.coin + ' held'
                      : loan && outstanding(target.status)
                        ? ' · ' + compactBalance(target.principal) + ' ' + target.pair.coin + ' outstanding'
                        : '') +
                    (at ? ' · ' + date(at) : '')
                const Icon = priority === 3 ? CircleCheck : at ? CalendarClock : CircleAlert
                return (
                  <div className="alertRow" key={key}>
                    <Icon
                      aria-hidden
                      className={priority === 0 ? 'urgent' : priority === 3 ? 'matched' : 'attention'}
                    />
                    <div>
                      <strong>{title}</strong>
                      <span>{detail}</span>
                      {grouped && <a href="#/portfolio">Manage all parts in Portfolio</a>}
                      {loan && target.pending && !!target.credits?.length && (
                        <span>
                          Estimated payout · {target.credits.map((c) => exact(c.amount) + ' ' + c.coin).join(' + ')}
                        </span>
                      )}
                    </div>
                    <button
                      aria-label={(grouped ? 'Review #' + target.id + ' · ' : 'Review ') + title + ' · ' + detail}
                      onClick={() => (automation && loan ? automate(target) : select(target))}
                    >
                      {grouped ? 'Review #' + target.id : 'Review'} <ArrowRight aria-hidden size={14} />
                    </button>
                  </div>
                )
              })
            }
          />
          <ChannelSettings key={account} account={account} />
          <div className="alertSettings">
            <div>
              <strong>Browser alerts</strong>
              <span>Only while connected with this tab visible. Amounts and wallet details stay hidden.</span>
            </div>
            <button role="switch" aria-label="Browser alerts" aria-checked={enabled} onClick={toggle}>
              <span />
            </button>
          </div>
          {enabled && <button onClick={testAlert}>Test browser alert</button>}
          {notice && (
            <p className="alertNote" role="status">
              {notice}
            </p>
          )}
        </section>
      )}
    </>
  )
}
export function Insights({ items, select, automate }: { automate: (l: Holding) => void; items: Snapshot; select: (l: Holding) => void }) {
  const t = useDisplayText()
  const active = items.loans.filter((l) => outstanding(l.status))
  // The receipt refresh can close the final loan before its confirmation paints.
  // Keep the review mounted until dismissed even when its card disappears.
  return (
    <>
      {!!active.length && <h2 className="section">{t('Open loans')}</h2>}
      <BorrowingCards automate={automate} loans={active} time={items.time} select={select} />
      {!!active.length && <LoanSummary active={active} items={items} />}
    </>
  )
}

function LoanSummary({ active, items }: { active: Holding[]; items: Snapshot }) {
  const t = useDisplayText()
  const date = useDate()
  const days = repaymentDays(active)
  return (
    <>
      {!!days.length && (
        <details className="panel pad">
          <summary>
            {t('Repayment calendar')} · {days.length} {t(days.length === 1 ? 'day' : 'days')} UTC
          </summary>
          <p>
            {t('Scheduled maturities only. Earlier interest payments are separate. Saved reminders won’t update when deadlines change.')}
          </p>
          {days.map(({ day, rows }) => (
            <details key={day}>
              <summary>
                {day} · {t('Loan')} × {rows.length}
              </summary>
              {rows.map((l) => (
                <p key={l.id}>
                  {t('Loan')} #{l.id} · {t('Loan principal')} · {exact(l.principal)} {l.pair.coin} · {displayTime(l.due!)}{' '}
                  {!l.borrowingId && l.due! > items.time && (
                    <a
                      download={'repayment-' + l.id + '.ics'}
                      href={
                        'data:text/calendar;charset=utf-8,' + encodeURIComponent(reminder(l.id, l.due!, items.time))
                      }
                    >
                      {t('Save reminder')}
                    </a>
                  )}
                </p>
              ))}
            </details>
          ))}
        </details>
      )}
      <p>
        {date(items.time)} · {t('Gross interest follows the current lender position before fees. Borrowing cost shows the amount above principal to repay now. These figures exclude past payments.')}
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
              if (value === undefined) return t('Unavailable')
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
                    <dt>{t(label)}</dt>
                    <dd>{sum(i >= 2, i % 2 === 1)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )
        })}
      </section>
      <p>
        {t('Health below 1 can trigger liquidation. Values below 1.2 are flagged. Partial liquidation and other rules can apply above 1. Deadlines still apply when prices are unavailable.')}
      </p>
    </>
  )
}
export function Health({ l }: { l: Holding }) {
  const date = useDate()
  const t = useDisplayText()
  const stress = l.borrower && l.status === 0 ? stressedHealth(l.hf) : undefined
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
        {t(health(l.hf))} {l.hf !== undefined && '· ' + compactBalance(l.hf)}
      </b>
      {stress !== undefined && (
        <details>
          <summary>{t('What if collateral falls 10%?')}</summary>
          <p>
            Estimated health factor {exact(stress)} if the collateral price falls 10% against the loan asset, with
            unchanged debt and threshold and no top-up. Below 1 can trigger liquidation.
          </p>
          <p>
            Use Manage borrowing → Add collateral to pledge available vault funds directly. This does not refill the
            shared reserve.
          </p>
        </details>
      )}
      <span>
        {t('Loan to value')} · {l.ltv === undefined ? 'Unavailable' : pct(Number(l.ltv))} · {t('Liquidation threshold')}{' '}
        {l.threshold ? pct(l.threshold) : t('Unavailable')}
      </span>
      <span>
        {exact(l.principal)} {l.pair.coin} · {pct(l.rate)} APR · {t('Collateral')} {exact(l.collateral)} {l.pair.pledge}
      </span>
      <span>
        {t('Maturity')} · {l.due ? date(l.due) : 'Unavailable'}
        {l.checkpoint ? ' · Interest checkpoint ' + date(l.checkpoint) : ''}
      </span>
    </div>
  )
}
