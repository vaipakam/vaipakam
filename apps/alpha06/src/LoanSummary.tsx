import type { State } from './management.ts'
import { exact, pct } from './model.ts'
import { healthTextAtOpen } from './ltv.ts'
import { Help } from './help/Guide.tsx'
import { localTime } from './waitTime.ts'

export function LoanSummary({ s }: { s: State }) {
  const { p, loan, dates, at } = s
  if (!dates) return null
  const coin = (n?: bigint) => (n === undefined ? 'Unavailable' : exact(n) + ' ' + p.pair.coin)
  const current = at > dates[3] ? 2 : at >= dates[2] ? 1 : 0
  return (
    <>
      <div className="loanFacts">
        <strong>
          {p.borrower ? 'Borrowing' : 'Lending'} · {pct(Number(loan.interestRateBps))} APR
        </strong>
        <dl>
          <div>
            <dt>Principal outstanding</dt>
            <dd>{coin(loan.principal)}</dd>
          </div>
          {p.borrower ? (
            current !== 2 && (
              <>
                <div>
                  <dt>Full repayment</dt>
                  <dd>{coin(s.payoff || undefined)}</dd>
                </div>
              </>
            )
          ) : (
            <>
              <div>
                <dt>
                  Holder interest <Help topic="lending/records" />
                </dt>
                <dd>{coin(s.earned)}</dd>
              </div>
              <div>
                <dt>Held payments</dt>
                <dd>{coin(s.held)}</dd>
              </div>
            </>
          )}
          <div>
            <dt>Collateral</dt>
            <dd>
              {exact(loan.collateralAmount)} {p.pair.pledge}
            </dd>
          </div>
          <div>
            <dt>
              LTV · Health <Help topic="borrowing/loan-to-value" />
            </dt>
            <dd>
              {s.ltv === undefined ? 'Unavailable' : pct(Number(s.ltv))} · {healthTextAtOpen(s.hf)}
            </dd>
          </div>
          <div>
            <dt>Liquidation threshold</dt>
            <dd>{loan.liquidationLtvBpsAtInit ? pct(loan.liquidationLtvBpsAtInit) : 'Unavailable'}</dd>
          </div>
        </dl>
        {!p.borrower && <small>Interest and held payments are separate records. Final proceeds may differ.</small>}
      </div>
      <ol className="loanJourney" aria-label="Loan timeline">
        {['Term', at === dates[2] ? 'Due now' : 'Grace period', 'Grace ended'].map((x, i) => (
          <li key={x} aria-current={current === i ? 'step' : undefined}>
            {x}
          </li>
        ))}
      </ol>
      <div className="loanClock">
        <span>
          Due<strong>{localTime(dates[2])}</strong>
        </span>
        <span>
          Grace ends<strong>{localTime(dates[3])}</strong>
        </span>
      </div>
    </>
  )
}
