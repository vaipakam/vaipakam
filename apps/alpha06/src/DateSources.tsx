import { useState } from 'react'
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
export function DateSources(props: Props) {
  const { date, pair, viewer, account, lend, bookDays: days, intent } = props
  const { offers, now, exact, flexible, fits, unchecked, stamp } = props.snapshot
  if (date && !comparisonTerm(date, now / 1000, days)) return null
  const choices = termChoices(offers, days)
  const topic = 'markets/date-sources'
  const key = [
    pair.id,
    account,
    viewer,
    date,
    days,
    ...offers.map((o) => [o.id, o.owner, o.days, o.expiry, o.open, o.pro].join(':')),
  ].join('/')
  const dayLabel = new Intl.DateTimeFormat('en-GB', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const amount = (v: bigint) => (!stamp && !v ? '—' : compactBalance(v))
  return (
    <section
      id="date-sources"
      className="dateSources"
      tabIndex={-1}
      aria-label={lend ? 'Requests by term' : 'Funding by term'}
    >
      <div className="between">
        <strong>
          {lend ? 'Requests by term' : 'Funding by term'}
          <Help topic={topic} />
        </strong>
        <button
          type="button"
          onClick={() => document.querySelector<HTMLButtonElement>('.ticket .dateTrigger')?.focus()}
        >
          {days ? 'Edit date' : 'Choose date'}
        </button>
      </div>
      <small>
        {lend ? 'Time-based requests' : 'Time-based offers'} · {pair.coin} · if funded today (UTC)
      </small>
      {!!choices.length && (
        <div className="termChoices" role="group" aria-label="Compare posted terms">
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
                  <bdi>{dayLabel.format(new Date(day))}</bdi> · {d}d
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
            ? 'Up to three shortest posted terms.'
            : stamp
              ? 'No time-based orders on this side in the snapshot.'
              : 'Waiting for market data.'}
        </small>
      ) : (
        <>
          <dl>
            <div>
              <dt>Exact · {days}d</dt>
              <dd>{amount(exact)}</dd>
            </div>
            <div>
              <dt>{lend ? 'Shorter requests' : 'Longer offers'}</dt>
              <dd>{amount(flexible)}</dd>
            </div>
            {!lend && (
              <div>
                <dt>Auto-lend estimate</dt>
                <dd>{props.auto === undefined ? 'Unavailable' : compactBalance(props.auto)}</dd>
              </div>
            )}
          </dl>
          {!lend && props.auto !== undefined && <small>Auto-lend is separate and may include your own rules.</small>}
          {intent.draft && stamp && (
            <small className="termFit" role="status">
              {fits} {fits === 1 ? 'order overlaps' : 'orders overlap'} your fill range and posted APR limit.
              {unchecked > 0 && ' Unchecked · ' + unchecked} Collateral and other rules still apply.
            </small>
          )}
          {lend ? (
            <small>A matched loan uses the request’s term. Each direct take keeps its own terms.</small>
          ) : !stamp && !offers.length ? (
            <small>Waiting for market data.</small>
          ) : (
            <Comparison key={key} {...props} offers={offers} days={days} />
          )}
        </>
      )}
      <small className="termScope">
        {intent.mode === 'find' && (lend ? 'Search uses a maximum term. ' : 'Search uses a minimum term. ')}
        Amounts by term only. The same order can appear on several dates.{' '}
        {stamp && (
          <>
            Index fetched <bdi>{stamp}</bdi>.
          </>
        )}
      </small>
    </section>
  )
}

function Comparison({ offers, days, pair, account }: Props & { offers: Quote[]; days: number }) {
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
      <summary>Other interest terms and limits</summary>
      {empty ? (
        <p>No other lender offers in this snapshot.</p>
      ) : (
        <table>
          <caption>Same posted offers · {pair.coin}</caption>
          <thead>
            <tr>
              <th scope="col">Interest</th>
              <th scope="col">{days}d</th>
              {next && <th scope="col">{days - 1}d</th>}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Time-based</th>
              <td>{amount(current.exact + current.shorter)}</td>
              {next && <td>{amount(next.exact + next.shorter)}</td>}
            </tr>
            <tr>
              <th scope="row">Full term</th>
              <td>{current.unknown && !posted ? 'Unknown' : amount(posted)}</td>
              {next && (
                <td>
                  {next.unknown && !next.full && !next.flexible
                    ? 'Unknown'
                    : amount(next.full + next.flexible)}
                </td>
              )}
            </tr>
          </tbody>
        </table>
      )}
      {!empty && (
        <p>
          Longer offers included at {days}d · {amount(current.shorter)} time-based and{' '}
          {amount(current.flexible)} full-term with verified permission. A direct take keeps the posted term.
        </p>
      )}
      <p>
        {next
          ? 'A different term needs a new Auto-lend estimate.'
          : 'A dated request needs at least one whole day.'}{' '}
        This form uses time-based interest.
      </p>
      {unchecked > 0 && (
        <p>
          Offers with unchecked shorter terms · {unchecked}.{' '}
          {account && provider
            ? (!fresh || permissions.size < Math.min(32, longer.length)) && (
                <button type="button" disabled={status === 'checking'} onClick={check}>
                  {status === 'checking' ? 'Checking…' : 'Check lender terms'}
                </button>
              )
            : 'A connected wallet can check lender terms without signing.'}
        </p>
      )}
      {fresh && (
        <p>
          Checked {fresh.checked.size} offers at block {String(fresh.block)}. Up to 32 offers per check.
        </p>
      )}
      {status === 'failed' && <p role="status">Could not verify shorter terms.</p>}
      <p>These amounts overlap with the order book. Auto-lend may include your own rules.</p>
    </details>
  )
}
