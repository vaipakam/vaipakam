import { Calendar } from './EndDate.tsx'
import { useTransactionText } from './transactionContext.ts'
import { DisplayLanguage } from './displayContext.ts'
import { ruleText } from './ruleCopy.ts'
import { marketText } from './help/marketText.ts'
import { useContext, useState } from 'react'
import type { Address } from 'viem'
import { compactBalance, assets, type Pair, type Quote } from './model.ts'
import {
  comparisonTerm,
  forTerm,
  type TermSnapshot,
  shorterConsent,
  termChoices,
  timeBased,
  type MarketIntent,
} from './termComparison.ts'
import { Help } from './help/Guide.tsx'
import { useWalletProvider } from './walletContext.ts'
import { utcDate } from './planning.ts'
import './dateSources.css'

type Props = {
  snapshot: TermSnapshot
  lend: boolean
  setDate: (date: string) => void
  intent: MarketIntent
  date: string
  bookDays: number
  pair: Pair
  viewer?: Address
  account?: Address
  auto?: bigint
}
function useTerms() {
  const language = useContext(DisplayLanguage)
  const tx = useTransactionText()
  const duration = (days: number) => String(days) + (language === 'en' ? 'd' : ' ' + tx('days'))
  return {language, m: marketText(language), duration, tx}
}

export function DateSources(props: Props) {
  const [calendar, showCalendar] = useState(false)
  const {language, m, duration, tx} = useTerms()
  const { date, pair, viewer, account, lend, bookDays: days, intent } = props
  const { offers, now, exact, flexible, fits, unchecked, stamp } = props.snapshot
  if (date && !comparisonTerm(date, now / 1000, days)) return null
  const choices = termChoices(offers, days)
  const topic = lend ? 'markets/request-terms' : 'markets/date-sources'
  const key = [
    pair.id,
    account,
    viewer,
    date,
    days,
    ...offers.map((o) => [o.id, o.owner, o.days, o.expiry, o.open, o.pro].join(':')),
  ].join('/')
  const dayLabel = new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : language, { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const amount = (v: bigint) => (!stamp && !v ? '—' : compactBalance(v))
  return (
    <section
      id="date-sources"
      className="dateSources"
      tabIndex={-1}
      aria-label={m(lend ? 'requests' : 'funding')}
    >
      <div className="between">
        <strong>
          {m(lend ? 'requests' : 'funding')}
          <Help topic={topic} />
        </strong>
        <button
          type="button"
          className="chooseTermDate"
          aria-haspopup="dialog"
          onClick={() => showCalendar(true)}
        >
          {days ? m('edit') : ruleText(language)('Choose date')}
        </button>
      </div>
      {calendar && <Calendar
        topic={topic}
        date={date}
        close={() => showCalendar(false)}
        setDate={day => {
          props.setDate(day)
          // Depth remounts for a new term. Focus its replacement trigger.
          requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('#date-sources .chooseTermDate')?.focus({ preventScroll: true }))
        }}
      />}
      <small>
        {m(lend ? 'trequests' : 'toffers')} · <bdi>{pair.coin}</bdi> · {m('today')}
      </small>
      {!!choices.length && (
        <div className="termChoices" role="group" aria-label={m('terms')}>
          {choices.map((d) => {
            const day = utcDate(now, d)
            return (
              <button
                type="button"
                key={day}
                aria-pressed={d === days}
                onClick={() => {
                  if (d === days) return
                  props.setDate(day)
                  // The book remounts on term changes to clear stale Auto-lend data.
                  requestAnimationFrame(() =>
                    document
                      .querySelector<HTMLButtonElement>('#date-sources .termChoices [aria-pressed=true]')
                      ?.focus({ preventScroll: true }),
                  )
                }}
              >
                <span>
                  <bdi>{dayLabel.format(new Date(day))}</bdi> · {duration(d)}
                </span>
                <bdi>{amount(timeBased(offers, d).total)}</bdi>
              </button>
            )
          })}
        </div>
      )}
      {!days ? (
        <small>
          {choices.length
            ? m('short')
            : stamp
              ? m('none')
              : m('wait')}
        </small>
      ) : (
        <>
          <dl>
            <div>
              <dt>{m('exact')} · {duration(days)}</dt>
              <dd>{amount(exact)}</dd>
            </div>
            <div>
              <dt>{m(lend ? 'shorter' : 'longer')}</dt>
              <dd>{amount(flexible)}</dd>
            </div>
            {!lend && (
              <div>
                <dt>{m('auto')}<Help topic="lending/auto-lend" /></dt>
                <dd>{props.auto === undefined ? tx('Unavailable') : compactBalance(props.auto)}</dd>
              </div>
            )}
          </dl>
          {!lend && props.auto !== undefined && <small>{m('separate')}</small>}
          {intent.draft && stamp && (
            <small className="termFit" role="status">
              {fits} · {m('fit')}. {unchecked > 0 && m('unchecked') + ' · ' + unchecked + '. '}{m('limits')}
            </small>
          )}
          {lend ? (
            <small>{m('matched')}</small>
          ) : !stamp && !offers.length ? (
            <small>{m('wait')}</small>
          ) : (
            <Comparison key={key} {...props} offers={offers} days={days} />
          )}
        </>
      )}
      <small className="termScope">
        {intent.mode === 'find' && m(lend ? 'max' : 'min')+' '}
        {m('scope')}{' '}
        {stamp && (
          <>
            {m('index')} <bdi>{stamp}</bdi>.
          </>
        )}
      </small>
    </section>
  )
}

function Comparison({ offers, days, pair, account }: Props & { offers: Quote[]; days: number }) {
  const { m, duration, tx } = useTerms()
  const provider = useWalletProvider()
  const [result, set] = useState<{ checked: Map<number, boolean>; block: bigint; at: number }>()
  const [status, change] = useState<'idle' | 'checking' | 'failed'>('idle')
  const now = Date.now()
  const fresh = result && now >= result.at && now - result.at < 60000 ? result : undefined
  const permissions = fresh?.checked ?? new Map<number, boolean>()
  const current = forTerm(offers, days, permissions)
  const next = days > 1 ? forTerm(offers, days - 1, permissions) : undefined
  const longer = offers.filter((o) => !o.pro && o.days >= days && (days > 1 || o.days > days))
  const unchecked = longer.length - permissions.size
  async function check() {
    if (!account || !provider || status === 'checking') return
    change('checking')
    try {
      const { clients, diamond, portfolioAbi } = await import('./protocol.ts')
      const { client, guard, latest } = clients(provider, account)
      await guard()
      const block = await latest()
      if (Math.abs(Date.now() / 1000 - Number(block.timestamp)) > 120) throw Error()
      const batch = longer.slice(0, 32)
      const results = await client.multicall({
        blockNumber: block.number,
        contracts: batch.map((o) => ({
          address: diamond,
          abi: portfolioAbi,
          functionName: 'getOfferDetails',
          args: [BigInt(o.id)],
        })),
      })
      await guard()
      const checked = new Map<number, boolean>()
      results.forEach((row, i) => {
        if (row.status !== 'success') return
        const q = batch[i]
        const consent = shorterConsent(
          q,
          row.result as Parameters<typeof shorterConsent>[1],
          assets[pair.coin],
          assets[pair.pledge],
          block.timestamp,
        )
        if (consent !== undefined) checked.set(q.id, consent)
      })
      set({ checked, block: block.number, at: Date.now() })
      change(checked.size ? 'idle' : 'failed')
    } catch {
      change('failed')
    }
  }
  const amount = (n: bigint) => compactBalance(n)
  const posted = current.full + current.flexible
  const empty = !offers.length
  return (
    <details>
      <summary>{m('other')}</summary>
      {empty ? (
        <p>{m('empty')}</p>
      ) : (
        <table>
          <caption>{m('same')} · {pair.coin}</caption>
          <thead>
            <tr>
              <th scope="col">{tx('Interest')}</th>
              <th scope="col">{duration(days)}</th>
              {next && <th scope="col">{duration(days - 1)}</th>}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{m('time')}</th>
              <td>{amount(current.exact + current.shorter)}</td>
              {next && <td>{amount(next.exact + next.shorter)}</td>}
            </tr>
            <tr>
              <th scope="row">{m('full')}</th>
              <td>{current.unknown && !posted ? tx('Unknown') : amount(posted)}</td>
              {next && (
                <td>
                  {next.unknown && !next.full && !next.flexible
                    ? tx('Unknown')
                    : amount(next.full + next.flexible)}
                </td>
              )}
            </tr>
          </tbody>
        </table>
      )}
      {!empty && (
        <p>
          {m('included')} · {duration(days)}<br/>
          {m('time')} · {amount(current.shorter)}<br/>
          {m('full')} · {amount(current.flexible)} ({m('permission')}). {m('direct')}
        </p>
      )}
      <p>
        {next
          ? m('newEstimate')
          : m('whole')}{' '}
        {m('basis')}
      </p>
      {unchecked > 0 && (
        <p>
          {m('pending')} · {unchecked}.{' '}
          {account && provider
            ? (!fresh || permissions.size < Math.min(32, longer.length)) && (
                <button type="button" disabled={status === 'checking'} onClick={check}>
                  {status === 'checking' ? m('checking') : m('check')}
                </button>
              )
            : m('wallet')}
        </p>
      )}
      {fresh && (
        <p>
          {m('checked')} · {fresh.checked.size} · {m('block')} {String(fresh.block)}
        </p>
      )}
      {status === 'failed' && <p role="status">{m('failed')}</p>}
      <p>{m('overlap')} {m('separate')}</p>
    </details>
  )
}
