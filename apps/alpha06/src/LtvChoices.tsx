import { useContext } from 'react'
import { DisplayLanguage } from './displayContext.ts'
import { marketText } from './help/marketText.ts'
import { ltvChoices } from './ltv.ts'
import { pct } from './model.ts'

export function LtvChoices({ upper, value, available, change }: {
  upper: number
  value?: number
  available?: (bps: number) => boolean
  change: (bps: number) => void
}) {
  const m = marketText(useContext(DisplayLanguage))
  const choices = ltvChoices(upper)
  if (!choices.length) return null
  return (
    <div className="ltvChoices" role="group" aria-label={m('targets')}>
      <strong>{m('targets')}</strong>
      <div>
        {choices.map(bps => (
          <button key={bps} type="button" disabled={available && !available(bps)} aria-pressed={value === bps} onClick={() => change(bps)}>
            <bdi dir="ltr">{pct(bps)}</bdi>
          </button>
        ))}
      </div>
      <small>{m('tradeoff')}</small>
    </div>
  )
}
