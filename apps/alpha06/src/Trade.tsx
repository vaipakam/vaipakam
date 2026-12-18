import { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { type Address } from 'viem'
import { type Pair, type Quote, exact, number, units, parse } from './model.ts'
import { matches } from './planning.ts'
import { Token, Pages } from './ui.tsx'
import { type Trade } from './protocol.ts'

function approx(n: bigint) {
  const text = number(units(n))
  return (text.replaceAll(',', '') === exact(n) ? '' : '≈ ') + text
}
export function Ticket({
  pair,
  initial,
  orders,
  account,
  connect,
  review,
}: {
  pair: Pair
  initial: boolean
  orders: Quote[]
  account?: Address
  connect: () => void
  review: (trade: Trade) => void
}) {
  const [find, mode] = useState(false)
  const [lend, set] = useState(initial),
    [principal, amount] = useState(''),
    [security, lock] = useState(''),
    [apr, rate] = useState(''),
    [term, days] = useState('30')
  const a = parse(principal),
    c = parse(security),
    r = Number(parse(apr, 2)),
    d = Number(term)
  const ok = a > 0n && c > 0n && r > 0 && r <= 10000 && Number.isInteger(d) && d > 0 && d <= 365
  const valid =
    (!principal || a > 0n) &&
    (!security || c > 0n) &&
    (!apr || (r > 0 && r <= 10000)) &&
    Number.isInteger(d) &&
    d >= 1 &&
    d <= 365
  const list =
    find && valid
      ? matches(orders, { lend, pair: pair.id, account, amount: a, collateral: c, apr: r, days: d }, Date.now() / 1000)
      : []
  return (
    <aside className="panel ticket">
      <div className="switch">
        {[true, false].map((l) => (
          <button
            key={String(l)}
            aria-pressed={lend === l}
            onClick={() => {
              if (l !== lend) {
                amount('')
                lock('')
                rate('')
                set(l)
              }
            }}
          >
            {l ? 'Lend' : 'Borrow'}
          </button>
        ))}
      </div>
      <div className="switch section">
        {[true, false].map((x) => (
          <button key={String(x)} aria-pressed={x === find} onClick={() => mode(x)}>
            {x ? 'Find matches' : 'Post order'}
          </button>
        ))}
      </div>
      <h2>{find ? 'Find a ' + (lend ? 'borrower' : 'lender') : lend ? 'New lending offer' : 'New borrow request'}</h2>
      {lend && (
        <p>
          <a href="#/portfolio/auto">Set up Auto-lend in Portfolio →</a>
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (find) return
          if (!account) connect()
          else if (ok) review({ pair, lend, amount: a, collateral: c, rate: r, days: d })
        }}
      >
        <label>
          {find && lend ? 'Up to · ' : ''}Amount to {lend ? 'lend' : 'borrow'}
          <span className="input">
            <input inputMode="decimal" placeholder="0.00" value={principal} onChange={(e) => amount(e.target.value)} />
            <Token coin={pair.coin} />
            {pair.coin}
          </span>
        </label>
        <label>
          {find ? (lend ? 'Minimum collateral' : 'Maximum collateral') : 'Collateral'}{' '}
          {!find && (lend ? 'required' : 'to lock')}
          <span className="input">
            <input inputMode="decimal" placeholder="0.00" value={security} onChange={(e) => lock(e.target.value)} />
            <Token coin={pair.pledge} />
            {pair.pledge}
          </span>
        </label>
        <div className="two">
          <label>
            {find ? (lend ? 'Min APR' : 'Max APR') : 'Annual rate'}
            <span className="input">
              <input inputMode="decimal" placeholder="0.00" value={apr} onChange={(e) => rate(e.target.value)} />%
            </span>
          </label>
          <label>
            {find ? (lend ? 'At most' : 'At least') : 'Loan term'}
            <span className="input">
              <input inputMode="numeric" value={term} onChange={(e) => days(e.target.value)} />
              days
            </span>
          </label>
        </div>
        {find ? (
          <>
            <p>
              Only the term is required. Ranked by APR. Each order is accepted in full for its stated term, with
              interest for time borrowed and partial repayment allowed. Review checks eligibility.
            </p>
            {!valid ? (
              <p role="alert">Check amounts, APR (up to 100%) and term (1–365 days).</p>
            ) : !list.length ? (
              <p>No matching orders. Adjust your limits or post a new order.</p>
            ) : (
              <>
                <b>
                  {list.length} potential {list.length === 1 ? 'match' : 'matches'}
                </b>
                <Pages
                  key={[principal, security, apr, term, lend].join('/')}
                  rows={list}
                  size={4}
                  render={(rows) =>
                    rows.map((q) => (
                      <div className="match" key={q.id}>
                        <div className="between">
                          <b>
                            {q.rate / 100}% APR · {q.days} days
                          </b>
                          <button type="button" onClick={() => review(direct(pair, q))}>
                            Review #{q.id}
                          </button>
                        </div>
                        {exact(q.direct)} {pair.coin} · {exact(q.collateral)} {pair.pledge} collateral
                      </div>
                    ))
                  }
                />
              </>
            )}
          </>
        ) : (
          <>
            <p>Choose 1–365 days and up to 100% APR with two decimal places. The term starts at funding.</p>
            <div className="summary between">
              Interest over the full term <b>{ok ? approx((a * BigInt(r * d)) / 3650000n) + ' ' + pair.coin : '—'}</b>
            </div>
            <p>One full fill · Open for 7 days · Partial repayment allowed. Interest runs only while borrowed.</p>
            <button className="primary" disabled={!!account && !ok}>
              {!account ? 'Connect wallet' : lend ? 'Review offer' : 'Review request'}
              <ArrowRight />
            </button>
          </>
        )}{' '}
      </form>
    </aside>
  )
}

export function direct(pair: Pair, q: Quote): Trade {
  return { pair, lend: !q.lender, amount: q.direct, collateral: q.collateral, rate: q.rate, days: q.days, take: q }
}
