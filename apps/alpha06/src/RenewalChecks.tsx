import { Notice } from './Notice.tsx'
import { exact, pct } from './model.ts'
import type { State } from './management.ts'
import { localTime } from './waitTime.ts'

export function RenewalChecks({ s }: { s: State }) {
  const c = s.checks
  if (!c) return null
  const coin = (n: bigint) => exact(n) + ' ' + s.p.pair.coin
  const f = c.funding
  return (
    <section className="loanFacts">
      {c.reason && <strong><Notice text={c.reason}/></strong>}
      <dl>
        {(
          [
            ['Borrower', c.borrower],
            ['Lender', c.lender],
          ] as const
        ).map(([label, cap]) => (
          <div key={label}>
            <dt>{label} permission</dt>
            <dd>
              {!cap
                ? 'Unavailable'
                : !cap.enabled
                  ? 'Inactive'
                  : pct(cap.minRateBps) + ' – ' + pct(cap.maxRateBps) + ' · until ' + localTime(cap.maxNewExpiry)}
            </dd>
          </div>
        ))}
        {c.until !== 0n && (
          <div>
            <dt>Offer end limit</dt>
            <dd>{c.until === undefined ? 'Unavailable' : localTime(c.until)}</dd>
          </div>
        )}
        {c.fee !== undefined && (
          <div>
            <dt>Extension fee</dt>
            <dd>{coin(c.fee)}</dd>
          </div>
        )}
        {c.borrower?.enabled && (
          <div>
            <dt>Fee limit</dt>
            <dd>{coin(c.borrower.maxExtensionFee)}</dd>
          </div>
        )}
        {f && (
          <>
            <div>
              <dt>Reserve</dt>
              <dd>{coin(f[1])}</dd>
            </div>
            <div>
              <dt>Usable vault funds</dt>
              <dd>{coin(f[2])}</dd>
            </div>
            <div>
              <dt>Current charge limit</dt>
              <dd>{coin(f[3])}</dd>
            </div>
          </>
        )}
      </dl>
      {c.aboveLimit && <p>The quoted fee exceeds the borrower’s limit.</p>}
      {f && f[1] + f[2] < f[3] && (
        <p>Available funds are {coin(f[3] - f[1] - f[2])} below the upper estimate. The actual charge can be lower.</p>
      )}
      <small>
        The preview reports the first refusal. Funding, fees and network pauses are checked again at review.
      </small>
    </section>
  )
}
