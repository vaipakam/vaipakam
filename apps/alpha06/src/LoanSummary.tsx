import { useContext } from 'react'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { payoffParts, recordedClaim } from './positionRules.ts'
import type { State } from './management.ts'
import { exact, pct } from './model.ts'
import { healthTextAtOpen } from './ltv.ts'
import { Help } from './help/Guide.tsx'
import { localTime } from './waitTime.ts'

export function LoanSummary({ s }: { s: State }) {
  const t = useDisplayText()
  const locale = useContext(DisplayLanguage)
  const { p, loan, dates, at } = s
  if (!dates) return null
  const coin = (n?: bigint) => (n === undefined ? t('Unavailable') : exact(n) + ' ' + p.pair.coin)
  const claim = recordedClaim(s.worth, loan, p.pair)
  const charges = payoffParts(loan.principal, s.payoff, at, dates[2])
  const current = at > dates[3] ? 2 : at >= dates[2] ? 1 : 0
  return (
    <>
      <div className="loanFacts">
        <strong>
          {p.borrower ? t('Borrowing') : t('Lending')} · {pct(Number(loan.interestRateBps))} APR
        </strong>
        <dl>
          <div>
            <dt>{t('Principal outstanding')}</dt>
            <dd>{coin(loan.principal)}</dd>
          </div>
          {p.borrower ? (
            current !== 2 && (
              <>
                {charges && (
                  <div>
                    <dt>{t(charges.label)}</dt>
                    <dd>{coin(charges.amount)}</dd>
                  </div>
                )}
                <div>
                  <dt>{t('Full repayment')}</dt>
                  <dd>{coin(s.payoff || undefined)}</dd>
                </div>
              </>
            )
          ) : (
            <>
              <div>
                <dt>
                  {t('Interest earned before fees')} <Help topic="lending/records" />
                </dt>
                <dd>{coin(s.earned)}</dd>
              </div>
              <div>
                <dt>{t('Held payments')}</dt>
                <dd>{coin(s.held)}</dd>
              </div>
            </>
          )}
          <div>
            <dt>{t('Collateral')}</dt>
            <dd>
              {exact(loan.collateralAmount)} {p.pair.pledge}
            </dd>
          </div>
          <div>
            <dt>
              {t('LTV · Health')} <Help topic="borrowing/loan-to-value" />
            </dt>
            <dd>
              {s.ltv === undefined ? t('Unavailable') : pct(Number(s.ltv))} · {healthTextAtOpen(s.hf)}
            </dd>
          </div>
          <div>
            <dt>{t('Liquidation threshold')}</dt>
            <dd>{loan.liquidationLtvBpsAtInit ? pct(loan.liquidationLtvBpsAtInit) : t('Unavailable')}</dd>
          </div>
        </dl>
        {!p.borrower && (
          <small>
            {t('Interest earned can include interest already held. The two amounts cannot be added to estimate proceeds.')}
          </small>
        )}
      </div>
      {!p.borrower && (
        <details>
          <summary>{t('Fees and earlier claims')}</summary>
          <dl>
            <div>
              <dt>{t('Fee on interest at opening')}</dt>
              <dd>{loan.treasuryFeeBpsAtInit ? pct(loan.treasuryFeeBpsAtInit) : t('Unavailable')}</dd>
            </div>
            <div>
              <dt>{t('Earlier sellers owed first')}</dt>
              <dd>{coin(s.worth?.sellerClaimsAhead)}</dd>
            </div>
            <div>
              <dt>{t('Advance owed')}</dt>
              <dd>{coin(s.worth?.advanceOwed)}</dd>
            </div>
            <div>
              <dt>{t('Recorded claim')}</dt>
              <dd>{claim ? (claim.symbol ? exact(claim.amount) + ' ' + claim.symbol : t('None')) : t('Unavailable')}</dd>
            </div>
          </dl>
          <small>
            Past payments appear in the indexed wallet statement under Portfolio → Auto-lend. Indexing can lag.
          </small>
        </details>
      )}
      <ol className="loanJourney" aria-label={t('Loan timeline')}>
        {['Term', at === dates[2] ? 'Due now' : 'Grace period', 'Grace ended'].map((x, i) => (
          <li key={t(x)} aria-current={current === i ? 'step' : undefined}>
            {t(x)}
          </li>
        ))}
      </ol>
      <div className="loanClock">
        <span>
          {t('Due')}<strong>{localTime(dates[2], locale)}</strong>
        </span>
        <span>
          {t('Grace ends')}<strong>{localTime(dates[3], locale)}</strong>
        </span>
      </div>
    </>
  )
}
