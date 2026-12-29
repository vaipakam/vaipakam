import { useDisplayText } from './displayContext.ts'
import { useField } from './managementDraft.ts'
import { useEffect, useState } from 'react'
import type { Intent, State } from './management.ts'
import { releaseBalance, releaseHealth, installment } from './positionRules.ts'
import { exact, parse, pct } from './model.ts'
import { Help } from './help/Guide.tsx'
import { healthTextAtOpen, openingHealth } from './ltv.ts'

export function useEstimate<T>(state: State, key: string, read: () => Promise<T | undefined>) {
  const [data, set] = useState<{ state: State; key: string; value?: T }>()
  useEffect(() => {
    if (!key) return
    let live = true
    const timer = setTimeout(
      () =>
        void read().then(
          (value) => {
            if (live) set({ state, key, value })
          },
          () => {
            if (live) set({ state, key })
          },
        ),
      400,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [state, key])
  return data?.state === state && data.key === key ? data.value : undefined
}

export function PartialCost({ s, n }: { s: State; n: bigint }) {
  const t = useDisplayText()
  const { principal, collateralAmount, principalAsset, collateralAsset, liquidationLtvBpsAtInit: line } = s.loan
  const valid = n > 0n && n < principal
  const q = useEstimate(s, valid ? String(n) : '', async () => {
    const row = installment(
      principal,
      n,
      await s.read<Parameters<typeof installment>[2]>('previewPartialRepay', s.id, n, s.p.account),
    )
    if (!row) return null
    const hf = await openingHealth(s.read, principalAsset, row.remainingAfter, collateralAsset, collateralAmount, line)
    const ltv = await s
      .read<bigint>('calculateLTV', principalAsset, row.remainingAfter, collateralAsset, collateralAmount)
      .catch(() => undefined)
    return { ...row, hf, ltv }
  })
  const coin = (a: bigint) => exact(a) + ' ' + s.p.pair.coin
  if (!valid)
    return <small>{t('Enter less than the outstanding principal. Interest and late fees are added separately.')}</small>
  if (!q)
    return (
      <small>
        {q === null
          ? t('This payment could not be quoted. Check the amount.')
          : t('Payment estimate pending or unavailable. Review checks again.')}
      </small>
    )
  return (
    <section className="loanFacts draftRisk" aria-label={t('Payment estimate')}>
      <strong>{t('Estimated debit')} · {coin(q.payerTotal)}</strong>
      <dl>
        <div>
          <dt>{t('Principal payment')}</dt>
          <dd>{coin(n)}</dd>
        </div>
        <div>
          <dt>{t('Interest')}</dt>
          <dd>{coin(q.interestCharged - q.lateFee)}</dd>
        </div>
        <div>
          <dt>{t('Late fee')}</dt>
          <dd>{coin(q.lateFee)}</dd>
        </div>
        <div>
          <dt>{t('Principal left')}</dt>
          <dd>{coin(q.remainingAfter)}</dd>
        </div>
        <div>
          <dt>{t('Health · before → after')}</dt>
          <dd>
            {healthTextAtOpen(s.hf)} → {healthTextAtOpen(q.hf)}
          </dd>
        </div>
        <div>
          <dt>{t('LTV · before → after')}</dt>
          <dd>
            {s.ltv === undefined ? t('Unavailable') : pct(Number(s.ltv))} →{' '}
            {q.ltv === undefined ? t('Unavailable') : pct(Number(q.ltv))}
          </dd>
        </div>
        <div>
          <dt>{t('Collateral unchanged')}</dt>
          <dd>
            {exact(collateralAmount)} {s.p.pair.pledge}
          </dd>
        </div>
      </dl>
      <small>{t('Block')} {String(s.block)} · {t('Interest and discounts can change at confirmation.')}</small>
    </section>
  )
}

export function Release({ s, review }: { s: State; review: (i: Intent) => void }) {
  const t = useDisplayText()
  const [amount, edit] = useField('release')
  const n = parse(amount)
  const held = s.loan.collateralAmount
  const left = releaseBalance(held, s.releasable, n)
  const token = s.p.pair.pledge
  return (
    <details className="releaseLoan" data-task="collateral">
      <summary>{t('Release collateral to vault')}</summary>
      <p className="releaseHint">
        {t('Releasing collateral lowers health. The loan stays open.')} <Help topic="borrowing/adjust" />
      </p>
      {!s.releasable ? (
        <small>{s.releasable === 0n ? t('No collateral available to release.') : t('Release limit unavailable.')}</small>
      ) : (
        <>
          <label>
            {t('Amount to release')} · {token}
            <span className="input">
              <input inputMode="decimal" value={amount} onChange={(e) => edit(e.target.value)} />
            </span>
          </label>
          <small>
            <span className="limit">{t('Calculated limit')} <bdi>{exact(s.releasable)} {token}</bdi></span>{t('Listings, refinancing and other restrictions can block release.')}
          </small>
          {left ? (
            <p>
              {t('Remaining')} · {exact(left)} {token} · {t('Est. health')}{' '}
              {healthTextAtOpen(releaseHealth(s.hf, held, left)?.after)}
            </p>
          ) : (
            amount && <p>{t('Enter a positive amount within the limit.')}</p>
          )}
          <button disabled={!left} onClick={() => review({ kind: 'release', amount })}>
            {t('Review collateral release')}
          </button>
        </>
      )}
    </details>
  )
}
