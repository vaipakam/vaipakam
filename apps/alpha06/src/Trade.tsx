import { Slider } from './Slider.tsx'
import { PairAccess, useAccess } from './PairAccess.tsx'
import { useState, useEffect } from 'react'
import { ArrowRight } from 'lucide-react'
import { type Address } from 'viem'
import { type Pair, type Quote, exact, number, units, parse } from './model.ts'
import { MarketAuto } from './Auto.tsx'
import { EndDate } from './EndDate.tsx'
import { matches, exclusion } from './planning.ts'
import { Token, Pages } from './ui.tsx'
import { type Trade } from './protocol.ts'

function approx(n: bigint) {
  const text = number(units(n))
  return (text.replaceAll(',', '') === exact(n) ? '' : '≈ ') + text
}
export function Ticket({
  setBudget,
  pair,
  lend,
  set,
  date,
  setDate,
  days: d,
  orders,
  account,
  connect,
  review,
}: {
  setBudget: (x: { apr: number; amount: bigint }) => void
  pair: Pair
  lend: boolean
  set: (value: boolean) => void
  date: string
  setDate: (value: string) => void
  days: number
  orders: Quote[]
  account?: Address
  connect: () => void
  review: (trade: Trade) => void
}) {
  const access = useAccess(pair, account)
  const [find, mode] = useState(true)
  const [auto, automate] = useState(false)
  const [principal, amount] = useState(''),
    [security, lock] = useState(''),
    [apr, rate] = useState('')
  const a = parse(principal),
    c = parse(security),
    r = Number(parse(apr, 2))
  const floor = access.data?.minimum ?? 0n
  const ok = a >= floor && a > 0n && c > 0n && r > 0 && r <= 10000 && Number.isInteger(d) && d > 0 && d <= 365
  const valid =
    (!principal || a > 0n) &&
    (!security || c > 0n) &&
    (!apr || (r > 0 && r <= 10000)) &&
    Number.isInteger(d) &&
    d >= 0 &&
    d <= 365
  useEffect(() => {
    setBudget({ apr: valid && !lend ? r : 0, amount: valid && !lend ? a : 0n })
  }, [r, a, valid, lend, setBudget])
  const query = { lend, pair: pair.id, account, amount: a, collateral: c, apr: r, days: d || (lend ? Infinity : 0) }
  const now = Date.now() / 1000
  const list = find && valid ? matches(orders, query, now) : []
  const reasons = new Map<string, number>()
  if (find && valid)
    for (const o of orders) {
      if (o.lender === lend || o.pair !== pair.id) continue
      const why = exclusion(o, query, now)
      if (why) reasons.set(why, (reasons.get(why) ?? 0) + 1)
    }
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
                automate(false)
                set(l)
              }
            }}
          >
            {l ? 'Lend' : 'Borrow'}
          </button>
        ))}
      </div>
      <PairAccess key={pair.id + account} state={access} account={account} connect={connect} />
      <div className="switch section">
        {[true, false].map((x) => (
          <button
            key={String(x)}
            disabled={!x && !access.ready}
            aria-pressed={!auto && x === find}
            onClick={() => {
              automate(false)
              mode(x)
            }}
          >
            {x ? 'Find matches' : 'Post order'}
          </button>
        ))}
        {lend && (
          <button disabled={!access.ready} aria-pressed={auto} onClick={() => automate(true)}>
            Auto-lend
          </button>
        )}
      </div>
      {auto ? (
        account ? (
          <MarketAuto ready={access.ready} key={account} account={account} pair={pair} date={date} setDate={setDate} />
        ) : (
          <>
            <p>One balance can fund multiple requests up to your deadline.</p>
            <button className="primary" onClick={connect}>
              Connect wallet
            </button>
          </>
        )
      ) : (
        <>
          <h2>
            {find ? 'Find a ' + (lend ? 'borrower' : 'lender') : lend ? 'New lending offer' : 'New borrow request'}
          </h2>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (find) return
              if (!account) connect()
              else if (ok && access.ready) review({ pair, lend, amount: a, collateral: c, rate: r, days: d })
            }}
          >
            <EndDate
              optional={find}
              date={date}
              setDate={setDate}
              label={find ? (lend ? 'Funds due by' : 'Borrow until at least') : 'Target repayment date'}
            />
            <label>
              {find && lend ? 'Up to · ' : ''}Amount to {lend ? 'lend' : 'borrow'}
              <span className="input">
                <input
                  inputMode="decimal"
                  placeholder="0.00"
                  value={principal}
                  onChange={(e) => amount(e.target.value)}
                />
                <Token coin={pair.coin} />
                {pair.coin}
              </span>
            </label>
            {!find && !!floor && (
              <small>
                Minimum order · {exact(floor)} {pair.coin}
              </small>
            )}
            {lend && access.data && (
              <Slider
                label={pair.coin + ' wallet balance'}
                value={principal}
                set={amount}
                min={!find && floor ? floor : 1n}
                max={access.data.coin}
              />
            )}
            <label>
              {find ? (lend ? 'Minimum collateral' : 'Maximum collateral') : 'Collateral'}{' '}
              {!find && (lend ? 'required' : 'to lock')}
              <span className="input">
                <input inputMode="decimal" placeholder="0.00" value={security} onChange={(e) => lock(e.target.value)} />
                <Token coin={pair.pledge} />
                {pair.pledge}
              </span>
            </label>
            {!lend && access.data && (
              <Slider label={pair.pledge + ' wallet balance'} value={security} set={lock} max={access.data.pledge} />
            )}
            <label>
              {find ? (lend ? 'Min APR' : 'Max APR') : 'Annual rate'}
              <span className="input">
                <input inputMode="decimal" placeholder="0.00" value={apr} onChange={(e) => rate(e.target.value)} />%
              </span>
            </label>
            <Slider label="Annual rate" value={apr} set={rate} max={10000n} unit="%" />
            {find ? (
              <>
                <p>
                  Amount, collateral and APR filter this list only.{' '}
                  {lend
                    ? 'Accept a full request within your limit.'
                    : 'Repay early to save interest. Each loan has a due date, even when you search any term.'}
                </p>
                {reasons.size > 0 && (
                  <details className="match" open={!list.length}>
                    <summary>Why some orders don’t match</summary>
                    <small>First difference per order · based on the current index</small>
                    <dl>
                      {[...reasons].map(([label, count]) => (
                        <div key={label}>
                          <dt>{label}</dt>
                          <dd>{count}</dd>
                        </div>
                      ))}
                    </dl>
                    <button
                      type="button"
                      onClick={() => {
                        amount('')
                        lock('')
                        rate('')
                        setDate('')
                      }}
                    >
                      Clear limits and date
                    </button>
                  </details>
                )}
                {!lend && valid && d > 0 && (
                  <p>
                    Check Auto-lend in Market depth for {d}-day funding. Post a request to reach those lenders. A match
                    is not guaranteed.
                  </p>
                )}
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
                      key={[principal, security, apr, date, lend].join('/')}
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
                <p>
                  Choose a date in the next 365 days. The {d > 0 ? d + '-day' : 'fixed'} term starts at funding. A later
                  fill can move repayment past your target.
                </p>
                <div className="summary between">
                  Interest over the full term{' '}
                  <b>{ok ? approx((a * BigInt(r * d)) / 3650000n) + ' ' + pair.coin : '—'}</b>
                </div>
                <p>One full fill · Open for 7 days · Partial repayment allowed. Interest runs only while borrowed.</p>
                <button className="primary" disabled={!access.ready || !ok}>
                  {!account ? 'Connect wallet' : lend ? 'Review offer' : 'Review request'}
                  <ArrowRight />
                </button>
              </>
            )}{' '}
          </form>
        </>
      )}
    </aside>
  )
}

export function direct(pair: Pair, q: Quote): Trade {
  return { pair, lend: !q.lender, amount: q.direct, collateral: q.collateral, rate: q.rate, days: q.days, take: q }
}
