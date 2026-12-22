import { useState } from 'react'
import { discover, type Quote } from './buyers.ts'
import { buyerLabel } from './positionRules.ts'
import { exact } from './model.ts'
import type { State, Intent } from './management.ts'
export function BuyerSearch({ s, review }: { s: State; review: (i: Intent) => void }) {
  const [rows, set] = useState<Quote[]>([]),
    [chosen, select] = useState<Quote[]>([])
  const [message, say] = useState(''),
    [busy, wait] = useState(false),
    [page, next] = useState(0)
  async function scan(index: number) {
    wait(true)
    say('Checking offers and funded slots…')
    if (!index) {
      set([])
      select([])
    }
    try {
      const result = await discover(s.p, index)
      const fresh = index ? [...rows] : []
      for (const q of result.quotes)
        if (!fresh.some((x) => buyerLabel(x.source) === buyerLabel(q.source))) fresh.push(q)
      fresh.sort((a, b) => (a.received < b.received ? 1 : a.received > b.received ? -1 : 0))
      set(fresh)
      next(result.more ? index + 1 : 0)
      say(
        'Page ' +
          (index + 1) +
          ' · block ' +
          result.block +
          ' · ' +
          result.quotes.length +
          ' matches on this page.' +
          (result.partial ? ' Some checks unavailable.' : '') +
          ' Amounts are estimates. Review rechecks every selection.',
      )
    } catch {
      say('Buyer search unavailable. You can still check a specific buyer.')
    } finally {
      wait(false)
    }
  }
  return (
    <section className="buyerList">
      <button disabled={busy} onClick={() => scan(0)}>
        Find buyers
      </button>
      <small role="status">{message}</small>
      {!!page && (
        <button disabled={busy} onClick={() => scan(page)}>
          Check next page
        </button>
      )}
      {rows.map((q) => (
        <label key={buyerLabel(q.source)}>
          <input
            aria-label={buyerLabel(q.source) + ' · ' + exact(q.received) + ' ' + s.p.pair.coin}
            type="checkbox"
            checked={chosen.includes(q)}
            disabled={busy || (chosen.length >= 8 && !chosen.includes(q))}
            onChange={(e) => select(e.target.checked ? [...chosen, q] : chosen.filter((x) => x !== q))}
          />
          <span>
            {buyerLabel(q.source)}
            <strong>
              {exact(q.received)} {s.p.pair.coin}
            </strong>
          </span>
        </label>
      ))}
      {!!rows.length && (
        <>
          <small>
            Choose up to eight alternatives. The first successful buyer takes the whole position. The lowest reviewed
            credit applies to every buyer.
          </small>
          <button
            disabled={!chosen.length || busy}
            onClick={() => review({ kind: 'sell', sources: chosen.map((q) => q.source) })}
          >
            Review selected buyers · {chosen.length}
          </button>
        </>
      )}
    </section>
  )
}
