import { useState } from 'react'
import type { Address } from 'viem'
import { compactBalance, assets, type Pair, type Quote } from './model.ts'
import { comparisonTerm, forTerm, postedLenders, shorterConsent } from './termComparison.ts'
import { Help } from './help/Guide.tsx'
import { useWalletProvider } from './walletContext.ts'
import './dateSources.css'

type Props = {
  date: string
  bookDays: number
  now: number
  rows: Quote[]
  pair: Pair
  viewer?: Address
  account?: Address
  auto?: bigint
}
export function DateSources(props: Props) {
  const { date, now, rows, pair, viewer, account } = props
  const term = comparisonTerm(date, now / 1000, props.bookDays)
  if (!term) return null
  const offers = postedLenders(rows, pair.id, now / 1000, viewer ?? account)
  const key = [
    pair.id,
    account,
    viewer,
    date,
    term.termDays,
    ...offers.map((o) => [o.id, o.owner, o.days, o.expiry, o.open, o.pro].join(':')),
  ].join('/')
  return <Comparison key={key} {...props} offers={offers} days={term.termDays} />
}

function Comparison({ offers, days, pair, account, auto, date }: Props & { offers: Quote[]; days: number }) {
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
    <section id="date-sources" className="dateSources" tabIndex={-1} aria-label="Funding by term">
      <div className="between">
        <strong>
          Funding by term
          <Help topic="markets/date-sources" />
        </strong>
        <button
          type="button"
          onClick={() => document.querySelector<HTMLButtonElement>('.ticket .dateTrigger')?.focus()}
        >
          Edit date
        </button>
      </div>
      <small>
        {date} UTC · {days}d today · {pair.coin}
      </small>
      <dl>
        <div>
          <dt>Time-based interest</dt>
          <dd>{amount(current.exact + current.shorter)}</dd>
        </div>
        <div>
          <dt>Full-term interest</dt>
          <dd>
            {current.unknown && !posted ? 'Unknown' : amount(posted)}
            {current.unknown > 0 && <small> {current.unknown} unchecked</small>}
          </dd>
        </div>
        <div>
          <dt>Auto-lend estimate</dt>
          <dd>{auto === undefined ? 'Unavailable' : amount(auto)}</dd>
        </div>
      </dl>
      <details>
        <summary>How the term changes</summary>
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
      <small>Posted amounts by term. Rates, collateral and other limits still apply.</small>
    </section>
  )
}
