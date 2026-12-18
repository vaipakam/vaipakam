import { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { type Address } from 'viem'
import { type Pair, type Quote, exact, number, units, parse } from './model.ts'
import { Token } from './ui.tsx'
import { type Trade } from './protocol.ts'

function approx(n: bigint) {
  const text = number(units(n))
  return (text.replaceAll(',', '') === exact(n) ? '' : '≈ ') + text
}
export function Ticket({
  pair,
  initial,
  account,
  connect,
  review,
}: {
  pair: Pair
  initial: boolean
  account?: Address
  connect: () => void
  review: (trade: Trade) => void
}) {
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
      <h2>{lend ? 'New lending offer' : 'New borrow request'}</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!account) connect()
          else if (ok) review({ pair, lend, amount: a, collateral: c, rate: r, days: d })
        }}
      >
        <label>
          Amount to {lend ? 'lend' : 'borrow'}
          <span className="input">
            <input inputMode="decimal" placeholder="0.00" value={principal} onChange={(e) => amount(e.target.value)} />
            <Token coin={pair.coin} />
            {pair.coin}
          </span>
        </label>
        <label>
          Collateral {lend ? 'required' : 'to lock'}
          <span className="input">
            <input inputMode="decimal" placeholder="0.00" value={security} onChange={(e) => lock(e.target.value)} />
            <Token coin={pair.pledge} />
            {pair.pledge}
          </span>
        </label>
        <div className="two">
          <label>
            Annual rate
            <span className="input">
              <input inputMode="decimal" placeholder="0.00" value={apr} onChange={(e) => rate(e.target.value)} />%
            </span>
          </label>
          <label>
            Loan term
            <span className="input">
              <input inputMode="numeric" value={term} onChange={(e) => days(e.target.value)} />
              days
            </span>
          </label>
        </div>
        <p>Choose 1–365 days and up to 100% APR with two decimal places. The term starts at funding.</p>
        <div className="summary between">
          Interest over the full term <b>{ok ? approx((a * BigInt(r * d)) / 3650000n) + ' ' + pair.coin : '—'}</b>
        </div>
        <p>One full fill · Open for 7 days · Partial repayment allowed. Interest runs only while borrowed.</p>
        <button className="primary" disabled={!!account && !ok}>
          {!account ? 'Connect wallet' : lend ? 'Review offer' : 'Review request'}
          <ArrowRight />
        </button>
      </form>
    </aside>
  )
}

export function direct(pair: Pair, q: Quote): Trade {
  return { pair, lend: !q.lender, amount: q.direct, collateral: q.collateral, rate: q.rate, days: q.days, take: q }
}
