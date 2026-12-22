import { useField } from './managementDraft.ts'
import { useEffect, useState } from 'react'
import type { Intent, State } from './management.ts'
import { releaseBalance, installment } from './positionRules.ts'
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
  const { principal, collateralAmount, principalAsset, collateralAsset, liquidationLtvBpsAtInit: line } = s.loan
  const valid = n > 0n && n < principal
  const q = useEstimate(s, valid ? String(n) : '', async () => {
    const row = installment(
      principal,
      n,
      await s.read<Parameters<typeof installment>[2]>('previewPartialRepay', s.id, n),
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
    return <small>Enter less than the outstanding principal. Interest and late fees are added separately.</small>
  if (!q)
    return (
      <small>
        {q === null
          ? 'This payment could not be quoted. Check the amount.'
          : 'Payment estimate pending or unavailable. Review checks again.'}
      </small>
    )
  return (
    <section className="loanFacts draftRisk" aria-label="Payment estimate">
      <strong>Estimated debit · {coin(q.payerTotal)}</strong>
      <dl>
        <div>
          <dt>Principal payment</dt>
          <dd>{coin(n)}</dd>
        </div>
        <div>
          <dt>Interest</dt>
          <dd>{coin(q.interestCharged - q.lateFee)}</dd>
        </div>
        <div>
          <dt>Late fee</dt>
          <dd>{coin(q.lateFee)}</dd>
        </div>
        <div>
          <dt>Principal left</dt>
          <dd>{coin(q.remainingAfter)}</dd>
        </div>
        <div>
          <dt>Health · before → after</dt>
          <dd>
            {healthTextAtOpen(s.hf)} → {healthTextAtOpen(q.hf)}
          </dd>
        </div>
        <div>
          <dt>LTV · before → after</dt>
          <dd>
            {s.ltv === undefined ? 'Unavailable' : pct(Number(s.ltv))} →{' '}
            {q.ltv === undefined ? 'Unavailable' : pct(Number(q.ltv))}
          </dd>
        </div>
        <div>
          <dt>Collateral unchanged</dt>
          <dd>
            {exact(collateralAmount)} {s.p.pair.pledge}
          </dd>
        </div>
      </dl>
      <small>Block {String(s.block)} · Interest and discounts can change at confirmation.</small>
    </section>
  )
}

export function Release({ s, review }: { s: State; review: (i: Intent) => void }) {
  const [amount, edit] = useField('release')
  const n = parse(amount)
  const held = s.loan.collateralAmount
  const left = releaseBalance(held, s.releasable, n)
  const token = s.p.pair.pledge
  return (
    <details className="releaseLoan" data-task="collateral">
      <summary>Release collateral to vault</summary>
      <p>
        Releasing collateral lowers health. The loan stays open. <Help topic="borrowing/adjust" />
      </p>
      {!s.releasable ? (
        <small>{s.releasable === 0n ? 'No collateral available to release.' : 'Release limit unavailable.'}</small>
      ) : (
        <>
          <label>
            Amount to release · {token}
            <span className="input">
              <input inputMode="decimal" value={amount} onChange={(e) => edit(e.target.value)} />
            </span>
          </label>
          <small>
            Calculated limit · {exact(s.releasable)} {token}. Listings, refinancing and other restrictions can block
            release.
          </small>
          {left ? (
            <p>
              Remaining · {exact(left)} {token} · Est. health{' '}
              {healthTextAtOpen(s.hf && s.hf < (1n << 256n) - 1n ? (s.hf * left) / held : undefined)}
            </p>
          ) : (
            amount && <p>Enter a positive amount within the limit.</p>
          )}
          <button disabled={!left} onClick={() => review({ kind: 'release', amount })}>
            Review collateral release
          </button>
        </>
      )}
    </details>
  )
}
