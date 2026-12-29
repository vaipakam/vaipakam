import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { LtvChoices } from './LtvChoices.tsx'
import { marketText } from './help/marketText.ts'
import { useLayoutEffect, useState, useEffect, useContext } from 'react'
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
  security,
}: {
  account?: Address
  pair: Pair
  lend: boolean
  a: bigint
  c: bigint
  find: boolean
  setLoan: (s: string) => void
  security: string
  setPledge: (s: string) => void
}) {
  const t = useDisplayText()
  const language = useContext(DisplayLanguage)
  const { result: r, refresh } = usePairRisk(pair, account)
  const [fixedLoan, fix] = useState(lend)
  const m = marketText(language)
  const [choice, select] = useState<{ source: typeof r; bps: number; applied: string }>()
  // Recalculate only for edits to the loan under the same quote. A manual
  // collateral edit or a new price must never be overwritten by a prior choice.
  const target = choice && choice.source === r && security === choice.applied && fixedLoan ? choice.bps : undefined
  const eligible = lend && !find && fixedLoan && r?.prices && r.minimum !== undefined && a > 0n && a >= r.minimum
  const calculated = eligible && target && r?.prices && targetAmount(r.prices, true, a, BigInt(target), r)
  useLayoutEffect(() => {
    if (!choice) return
    if (!target) {
      select(undefined)
      return
    }
    // Preserve the choice while replacing the principal, never the old pledge.
    if (!calculated) {
      if (choice.applied) {
        select({ ...choice, applied: '' })
        setPledge('')
      }
      return
    }
    const applied = exact(calculated)
    if (applied !== choice.applied) {
      select({ ...choice, applied })
      setPledge(applied)
    }
  }, [choice, calculated, target, setPledge])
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
      <dl className="openingLimits">
        <dt>{t('Opening cap')}</dt>
        <dd><bdi dir="ltr">{pct(Number(upper))}</bdi></dd>
        <dt>{t('Required health')}</dt>
        <dd><bdi dir="ltr">≥ {exact(required)}</bdi></dd>
        <dt>{t('Liquidation threshold')}</dt>
        <dd><bdi dir="ltr">{pct(line)}</bdi></dd>
      </dl>
      {!a && c > 0n && <small>{t('Health requires a loan amount.')}</small>}
      {eligible && p && upper > 1n && (
        <>
          <LtvChoices upper={Number(upper)} value={target}
            available={bps => !!targetAmount(p, true, a, BigInt(bps), r)} change={bps => {
            const n = targetAmount(p, true, a, BigInt(bps), r)
            if (!n) return
            const applied = exact(n)
            select({ source: r, bps, applied })
            setPledge(applied)
          }} />
          {target && <div className="ltvResult">
            <small role="status">{m('required')} · <bdi dir="ltr">{security} {pair.pledge}</bdi></small>
            <small>{m('autoPledge')}</small>
            <button type="button" onClick={() => select(undefined)}>{m('manualPledge')}</button>
          </div>}
        </>
      )}
      {metrics && (
        <>
          <dl className="draftMetrics">
            <dt>LTV</dt>
            <dd><bdi dir="ltr">{metrics.ltv === 0n ? '<0.01%' : pct(Number(metrics.ltv))}</bdi></dd>
            <dt>{t('Est. health')}</dt>
            <dd><bdi dir="ltr">{healthLabel(metrics.hf)}</bdi></dd>
          </dl>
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
                  select(undefined)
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
          <table className="priceScenarios" aria-label={t('Collateral price scenarios')}>
            <thead>
              <tr>
                <th scope="col">{t('Price change')}</th>
                <th scope="col">LTV</th>
                <th scope="col">{t('Health factor')}</th>
              </tr>
            </thead>
            <tbody>
              {[5, 10, 20, 30].map((drop) => {
                const m = afterFall(p, a, c, line, drop)
                return (
                  <tr key={drop}>
                    <th scope="row"><bdi dir="ltr">−{drop}%</bdi></th>
                    {m ? (
                      <>
                        <td><bdi dir="ltr">{pct(Number(m.ltv))}</bdi></td>
                        <td>
                          <bdi dir="ltr">{healthLabel(m.hf)}</bdi>
                          {m.hf < 10n ** 18n && <small>{t('Below 1')}</small>}
                        </td>
                      </>
                    ) : (
                      <td colSpan={2}>{t('Unavailable')}</td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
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
