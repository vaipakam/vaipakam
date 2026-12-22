import { useState, useEffect } from 'react'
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
          <button type="button" onClick={refresh}>
            LTV limits unavailable · Retry
          </button>
        ) : (
          'Checking opening limits…'
        )}
      </small>
    )
  const { prices: p, upper, line, required } = r
  const fixed = fixedLoan ? a : c
  const minimum = find ? 0n : r.minimum
  const lower = p && !fixedLoan && minimum ? orderLower(p, minimum, c) : 1n
  const metrics = p && draftMetrics(p, a, c, line)
  const limit = p && targetAmount(p, fixedLoan, fixed, upper, r)
  return (
    <section className="draftRisk">
      <strong>
        {find ? 'Search amounts' : 'Draft amounts'} <Help topic="markets/ltv" />
      </strong>
      <small>
        Opening cap {pct(Number(upper))} · Required health ≥ {exact(required)}
        <br />
        Liquidation threshold {pct(line)}
      </small>
      {!a && c > 0n && <small>Health requires a loan amount.</small>}
      {metrics && (
        <>
          <strong>
            LTV {metrics.ltv === 0n ? '<0.01%' : pct(Number(metrics.ltv))} · Est. health {healthLabel(metrics.hf)}
          </strong>
          <small role="status">
            {metrics.hf < required || metrics.target > upper
              ? 'Outside opening limits'
              : check?.source === r && check.a === a && check.c === c
                ? check.text
                : 'Checking amounts…'}
          </small>
        </>
      )}
      {!upper ? (
        <small>Opening unavailable</small>
      ) : !p ? (
        <small>Prices unavailable</small>
      ) : (
        <>
          {minimum === undefined && <small>Order minimum unavailable. The slider uses price limits only.</small>}
          <small>Keep fixed</small>
          <div className="riskModes">
            {['Loan', 'Collateral'].map((s, i) => (
              <button key={s} type="button" aria-pressed={fixedLoan === !i} onClick={() => fix(!i)}>
                {s}
              </button>
            ))}
          </div>
          {!fixed ? (
            <small>Enter {fixedLoan ? 'a loan amount' : 'collateral'} to adjust the other amount.</small>
          ) : !limit || lower > upper || (!!minimum && fixedLoan && a < minimum) ? (
            <small>No slider range for this amount. Check the order minimum and opening cap.</small>
          ) : (
            <>
              <small>
                {fixedLoan ? 'Collateral at cap ' : 'Loan at cap '}
                {exact(limit)} {fixedLoan ? pair.pledge : pair.coin}
                {lower > 1n ? ' · First step by order size ' + pct(Number(lower)) + ' LTV' : ''}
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
                Adjusts {fixedLoan ? 'collateral' : 'loan amount'} in 0.01% LTV steps.{' '}
                {find ? 'Each match can have different amounts. ' : ''}Prices can change before filling.
              </small>
            </>
          )}
        </>
      )}
      {metrics && p && (
        <details>
          <summary>Collateral price scenarios</summary>
          <p>
            Est. price at health 1 ·{' '}
            {Number(exact(thresholdPrice(a, c, line)!)).toLocaleString('en-US', { maximumSignificantDigits: 6 })}{' '}
            {pair.coin} per {pair.pledge}
          </p>
          {[5, 10, 20, 30].map((drop) => {
            const m = afterFall(p, a, c, line, drop)
            return (
              <p key={drop}>
                −{drop}% ·{' '}
                {m ? (
                  <>
                    {pct(Number(m.ltv))} LTV · Health {healthLabel(m.hf)}
                    {m.hf < 10n ** 18n ? ' (below 1)' : ''}
                  </>
                ) : (
                  'Unavailable'
                )}
              </p>
            )
          })}
          <small>
            Only the collateral price changes. Interest, prices and fill terms can change the result. Liquidation can
            occur below health 1.
          </small>
        </details>
      )}
      <button type="button" onClick={refresh}>
        Refresh · Block {String(r.blockNumber)} · {new Date(Number(r.timestamp) * 1000).toLocaleTimeString()}
      </button>
    </section>
  )
}
