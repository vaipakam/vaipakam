import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { useState, useEffect, useContext } from 'react'
import type { Address } from 'viem'
import { exact, pct, type Pair } from './model.ts'
import { usePairRisk } from './usePairRisk.ts'
import { thresholdPrice, afterFall, draftMetrics, orderLower, targetAmount, healthLabel } from './ltv.ts'
import { RiskRange } from './RiskRange.tsx'
import { Help } from './help/Guide.tsx'
export function DraftRisk({
  account,
  pair,
  lend,
  a,
  c,
  find,
  setLoan,
  setPledge,
}: {
  account?: Address
  pair: Pair
  lend: boolean
  a: bigint
  c: bigint
  find: boolean
  setLoan: (s: string) => void
  setPledge: (s: string) => void
}) {
  const t = useDisplayText()
  const language = useContext(DisplayLanguage)
  const { result: r, refresh } = usePairRisk(pair, account)
  const [fixedLoan, fix] = useState(lend)
  const [check, set] = useState<{ source: typeof r; a: bigint; c: bigint; text: string }>()
  useEffect(() => {
    if (!r || !a || !c) return
    let live = true
    function done(text: string) {
      if (live) set({ source: r, a, c, text })
    }
    const id = setTimeout(
      () =>
        void r.verify(a, c).then(
          ([floor, , max]) => done(c < floor || a > max ? 'Outside opening limits' : 'Amount bounds checked'),
          () => done('Amount bounds unavailable'),
        ),
      450,
    )
    return () => {
      live = false
      clearTimeout(id)
    }
  }, [r, a, c])
  if (!r)
    return (
      <small>
        {r === null ? (
          <button className="riskRetry" type="button" onClick={refresh}>
            {t('LTV limits unavailable')} · {t('Retry')}
          </button>
        ) : (
          t('Checking opening limits…')
        )}
      </small>
    )
  const { prices: p, upper, line, required } = r
  const fixed = fixedLoan ? a : c
  const minimum = find ? 0n : r.minimum
  const lower = p && !fixedLoan && minimum ? orderLower(p, minimum, c) : 1n
  const metrics = p && draftMetrics(p, a, c, line)
  const bounds = metrics && (metrics.hf < required || metrics.target > upper
    ? 'Outside opening limits'
    : check?.source === r && check.a === a && check.c === c
      ? check.text
      : 'Checking amounts…')
  const limit = p && targetAmount(p, fixedLoan, fixed, upper, r)
  return (
    <section className="draftRisk">
      <strong>
        {t(find ? 'Search amounts' : 'Draft amounts')} <Help topic="markets/ltv" />
      </strong>
      <small>
        {t('Opening cap')} <bdi dir="ltr">{pct(Number(upper))}</bdi> · {t('Required health')} <bdi dir="ltr">≥ {exact(required)}</bdi>
        <br />
        {t('Liquidation threshold')} <bdi dir="ltr">{pct(line)}</bdi>
      </small>
      {!a && c > 0n && <small>{t('Health requires a loan amount.')}</small>}
      {metrics && (
        <>
          <strong>
            <bdi dir="ltr">LTV {metrics.ltv === 0n ? '<0.01%' : pct(Number(metrics.ltv))}</bdi>
            {' · '}{t('Est. health')} <bdi dir="ltr">{healthLabel(metrics.hf)}</bdi>
          </strong>
          <small role="status" aria-busy={bounds === 'Checking amounts…'}>
            {bounds && t(bounds)}
          </small>
        </>
      )}
      {!upper ? (
        <small>{t('Opening unavailable')}</small>
      ) : !p ? (
        <small>{t('Prices unavailable')}</small>
      ) : (
        <>
          {minimum === undefined && <small>{t('Order minimum unavailable. The slider uses price limits only.')}</small>}
          <small>{t('Keep fixed')}</small>
          <div className="riskModes">
            {['Loan', 'Collateral'].map((s, i) => (
              <button key={s} type="button" aria-pressed={fixedLoan === !i} onClick={() => fix(!i)}>
                {t(s)}
              </button>
            ))}
          </div>
          {!fixed ? (
            <small>{t(fixedLoan ? 'Enter the loan amount to adjust collateral.' : 'Enter collateral to adjust the loan amount.')}</small>
          ) : !limit || lower > upper || (!!minimum && fixedLoan && a < minimum) ? (
            <small>{t('No slider range for this amount under the order minimum and opening cap.')}</small>
          ) : (
            <>
              <small>
                {t(fixedLoan ? 'Collateral at cap' : 'Loan at cap')}{' '}
                <bdi dir="ltr">{exact(limit)} {fixedLoan ? pair.pledge : pair.coin}</bdi>
                {lower > 1n && <> · {t('First step by order size')} <bdi dir="ltr">{pct(Number(lower))} LTV</bdi></>}
              </small>
              <RiskRange
                lower={Number(lower)}
                upper={Number(upper)}
                line={line}
                metrics={metrics}
                value={metrics && Number(metrics.target)}
                change={(v) => {
                  const n = targetAmount(p, fixedLoan, fixed, BigInt(v), r)
                  if (n) (fixedLoan ? setPledge : setLoan)(exact(n))
                }}
              />
              <small>
                {t(fixedLoan ? 'Adjusts collateral in 0.01% LTV steps.' : 'Adjusts the loan amount in 0.01% LTV steps.')}{' '}
                {find && t('Each match can have different amounts.')+' '}{t('Prices can change before filling.')}
              </small>
            </>
          )}
        </>
      )}
      {metrics && p && (
        <details>
          <summary>{t('Collateral price scenarios')}</summary>
          <p>
            {t('Est. price at health 1')} ·{' '}
            <bdi dir="ltr">
              {Number(exact(thresholdPrice(a, c, line)!)).toLocaleString(language, { maximumSignificantDigits: 6 })}{' '}
              <span className="riskPair">{pair.coin} / {pair.pledge}</span>
            </bdi>
          </p>
          {[5, 10, 20, 30].map((drop) => {
            const m = afterFall(p, a, c, line, drop)
            return (
              <p key={drop}>
                <bdi dir="ltr">−{drop}%</bdi> ·{' '}
                {m ? (
                  <>
                    <bdi dir="ltr">{pct(Number(m.ltv))} LTV</bdi> · {t('Health factor')} <bdi dir="ltr">{healthLabel(m.hf)}</bdi>
                    {m.hf < 10n ** 18n ? ' (' + t('Below 1') + ')' : ''}
                  </>
                ) : (
                  t('Unavailable')
                )}
              </p>
            )
          })}
          <small>
            {t('Only the collateral price changes here. Interest, prices and loan terms can change the result. Liquidation can occur below health 1.')}
          </small>
        </details>
      )}
      <button type="button" onClick={refresh}>
        {t('Refresh')} · {t('Block')} {String(r.blockNumber)} · {new Date(Number(r.timestamp) * 1000).toLocaleTimeString(language)}
      </button>
    </section>
  )
}
