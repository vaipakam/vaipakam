import { useState } from 'react'
import { advancePage } from './buyers.ts'
import { type State, type Intent } from './management.ts'
import { useEstimate } from './LoanPreview.tsx'
import { listingWindow } from './positionRules.ts'
import { exact, parse, pct } from './model.ts'
import { localTime } from './waitTime.ts'
export function ListingEstimate({ s, rate, hours }: { s: State; rate: string; hours: string }) {
  const bps = parse(rate, 2)
  let expiry: bigint | undefined
  try {
    expiry = listingWindow(hours, s.at, s.dates![2]).expiry
  } catch {}
  const valid = bps > 0n && bps <= 10000n && expiry
  const result = useEstimate(s, valid ? bps + '-' + expiry : '', () =>
    s.read<[bigint, bigint]>('quoteSellerBounds', s.id, bps, expiry),
  )
  if (!valid) return <small>Enter a positive APR up to 100% and whole hours. At least one hour must remain.</small>
  const coin = (n: bigint) => exact(n) + ' ' + s.p.pair.coin
  const delta = result && result[0] - s.loan.principal
  return (
    <div className="draftRisk" aria-live="polite">
      <span>Estimated expiry · {localTime(valid)}</span>
      {!result?.[0] || delta === undefined ? (
        <small>Quote pending or unavailable. Review checks again.</small>
      ) : (
        <>
          <strong>Minimum to vault · {coin(result[0])}</strong>
          <span>
            {coin(delta < 0n ? -delta : delta)} {delta < 0n ? 'below' : 'above or equal to'} outstanding principal
          </span>
          <small>
            Up to {coin(result[1])} held payments can transfer with the position. The listing locks transfers and
            approvals.
          </small>
        </>
      )}
    </div>
  )
}

export function Providers({ s, n, review }: { s: State; n: bigint; review: (i: Intent) => void }) {
  const [query, set] = useState<{
    page: number
    run: number
    incomplete: boolean
    prior: Awaited<ReturnType<typeof advancePage>>['rows']
    state: State
  }>()
  const result = useEstimate(s, query?.state === s ? query.page + '-' + query.run : '', () =>
    advancePage(s, n, query!.page).catch(() => null),
  )
  const coin = (v: bigint) => exact(v) + ' ' + s.p.pair.coin
  return (
    <>
      <button
        disabled={!n || n > (s.options?.advanceCeiling ?? 0n)}
        onClick={() => set({ page: 0, state: s, incomplete: false, prior: [], run: (query?.run ?? 0) + 1 })}
      >
        {query?.state === s ? 'Restart provider search' : 'Find advance providers'}
      </button>
      {query && query.state === s && (
        <>
          <small role="status">
            {result === null
              ? 'Search unavailable.'
              : !result
                ? 'Checking funded slots…'
                : 'Page ' +
                  (query.page + 1) +
                  ' · ' +
                  result.rows.length +
                  ' eligible at block ' +
                  s.block +
                  (result.partial || query.incomplete
                    ? ' · Some checks unavailable'
                    : result.more
                      ? ' · More pages remain'
                      : query.prior.length + result.rows.length === 0
                        ? ' · No provider can fund this amount at this block.'
                        : ' · Search complete')}
          </small>
          {[...query.prior, ...(result?.rows ?? [])].map(({ source, q }) => (
            <div className="draftRisk" key={source.ref + source.slot}>
              <strong>
                To vault · {coin(q.received)} · {pct(Number(q.rateBps))} APR
              </strong>
              <small>
                Fee {coin(q.fee)} · Interest through grace {coin(q.interestToGraceEnd)}
              </small>
              <small>
                {source.ref} · Slot {source.slot}
              </small>
              <button onClick={() => review({ kind: 'advance', source, amount: exact(n) })}>Review this advance</button>
            </div>
          ))}

          {result?.more && (
            <button
              onClick={() =>
                set({
                  ...query,
                  page: query.page + 1,
                  incomplete: query.incomplete || result.partial,
                  prior: [...query.prior, ...result.rows],
                })
              }
            >
              Check next page
            </button>
          )}
        </>
      )}
    </>
  )
}
