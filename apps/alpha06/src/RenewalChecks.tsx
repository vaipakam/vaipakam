import { useAdvancedText } from './transactionContext.ts'
import {useContext} from 'react'
import { DisplayLanguage } from './displayContext.ts'
import {automationText} from './automationCopy.ts'
import { Notice } from './Notice.tsx'
import { exact, pct } from './model.ts'
import type { State } from './management.ts'
import { stamp } from './rules.ts'

export function RenewalChecks({ s }: { s: State }) {
  const locale=useContext(DisplayLanguage)
  const tr=automationText(locale)
  const a=useAdvancedText()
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
            <dt>{tr(label+' permission')}</dt>
            <dd>
              {!cap
                ? tr('Unavailable')
                : !cap.enabled
                  ? tr('Inactive')
                  : pct(cap.minRateBps) + ' – ' + pct(cap.maxRateBps) + ' · '+a('end')+' '+stamp(cap.maxNewExpiry)}
            </dd>
          </div>
        ))}
        {c.until !== 0n && (
          <div>
            <dt>{tr('Offer end limit')}</dt>
            <dd>{c.until === undefined ? tr('Unavailable') : stamp(c.until)}</dd>
          </div>
        )}
        {c.fee !== undefined && (
          <div>
            <dt>{tr('Extension fee')}</dt>
            <dd>{coin(c.fee)}</dd>
          </div>
        )}
        {c.borrower?.enabled && (
          <div>
            <dt>{tr('Fee limit')}</dt>
            <dd>{coin(c.borrower.maxExtensionFee)}</dd>
          </div>
        )}
        {f && (
          <>
            <div>
              <dt>{tr('Reserve')}</dt>
              <dd>{coin(f[1])}</dd>
            </div>
            <div>
              <dt>{tr('Usable vault funds')}</dt>
              <dd>{coin(f[2])}</dd>
            </div>
            <div>
              <dt>{tr('Current charge limit')}</dt>
              <dd>{coin(f[3])}</dd>
            </div>
          </>
        )}
      </dl>
      {c.aboveLimit && <p>{tr('The quoted fee exceeds the borrower’s limit.')}</p>}
      {f && f[1] + f[2] < f[3] && (
        <p>{coin(f[3] - f[1] - f[2])} · {tr('Gap to upper estimate. Actual charge may be lower.')}</p>
      )}
      <small>
        {tr('The preview reports the first refusal. Funding, fees and network pauses are checked again at review.')}
      </small>
    </section>
  )
}
