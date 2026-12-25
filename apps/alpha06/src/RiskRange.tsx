import { useDisplayText } from './displayContext.ts'
import { useState } from 'react'
import { pct } from './model.ts'
import { scale, healthLabel, riskBand } from './ltv.ts'

export function RiskRange({
  lower = 1,
  upper,
  line,
  value,
  metrics,
  change,
}: {
  lower?: number
  upper: number
  line: number
  value?: number
  metrics?: { ltv: bigint; hf: bigint }
  change: (bps: number) => void
}) {
  const t = useDisplayText()
  const [health, switchMode] = useState(false)
  if (lower > upper || lower < 1 || upper > 10000 || line <= 0) return null
  const clip = (n: number) => Math.max(lower, Math.min(upper, n))
  // The editable step rounds up so a keystroke never gets stuck on token rounding.
  // Color and copy use the loan itself. Even a fractional excess is above the cap.
  const displayed = metrics ? Number(metrics.ltv) : value
  const band = riskBand(value !== undefined && value > upper ? value : displayed, upper)
  const status = t({
    over: 'Above cap',
    near: displayed === upper ? 'At cap' : 'Within 10 points of cap',
    below: 'Below cap',
    empty: 'Unset',
  }[band])
  const label = (n: number) => healthLabel((BigInt(line) * scale) / BigInt(n))
  const text =
    displayed === undefined
      ? t('Unset')
      : health
        ? metrics
          ? healthLabel(metrics.hf)
          : displayed
            ? label(displayed)
            : t('Unavailable')
        : displayed === 0
          ? '<0.01%'
          : pct(displayed)
  const pos = Math.min(10000, value ?? 0)
  return (
    <div className="riskRange" data-band={band}>
      <div className="riskModes">
        {['LTV', 'Health factor'].map((s, i) => (
          <button key={s} type="button" aria-pressed={health === !!i} onClick={() => switchMode(!!i)}>
            {t(s)}
          </button>
        ))}
      </div>
      <small>
        <b>
          {metrics ? t(health ? 'Adjust health' : 'Adjust LTV') : t(health ? 'Target Health factor' : 'Target LTV')}
          {!metrics && ' · ' + text}
        </b>
        {value !== undefined && <span>{status}</span>}
      </small>
      {health ? (
        <>
          <input
            type="range"
            aria-label={t('Target Health factor')}
            aria-valuetext={text + ' · ' + status}
            min={lower}
            max={upper}
            step={1}
            value={upper + lower - clip(value ?? lower)}
            onChange={(e) => change(upper + lower - Number(e.target.value))}
          />
          <small>
            <span>{label(upper)}</span>
            <span>{label(lower)}</span>
          </small>
        </>
      ) : (
        <>
          <div className="riskTrack" dir="ltr">
            <div aria-hidden="true">
              <i style={{ width: pos / 100 + '%' }} />
              <b style={{ left: upper / 100 + '%' }} />
              {value !== undefined && <span style={{ left: pos / 100 + '%' }} />}
            </div>
            <input
              type="range"
              aria-label={t('Target LTV')}
              aria-valuetext={text + ' · ' + status + ' · ' + t('Cap') + ' ' + pct(upper)}
              min={0}
              max={10000}
              step={1}
              value={pos}
              onChange={(e) => change(clip(Number(e.target.value)))}
            />
          </div>
          <small dir="ltr">
            <span>0%</span>
            <strong>│ {t('Cap')} {pct(upper)}</strong>
            <span>100%</span>
          </small>
        </>
      )}
      {lower === upper && (
        <button type="button" onClick={() => change(lower)}>
          {t('Set LTV')} · {pct(lower)}
        </button>
      )}
    </div>
  )
}
