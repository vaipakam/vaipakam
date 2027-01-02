import { useState, useContext } from 'react'
import { DisplayLanguage } from './displayContext.ts'
import { matchText } from './matchText.ts'
import { exact, parse } from './model.ts'
import { feeMinimum } from './orderBook.ts'
import './routes.css'

export function FillEstimate({ amount, floor, coin, current, apply }: {
  amount: bigint; floor: bigint; coin: string; current: bigint; apply: (minimum: bigint) => void
}) {
  const [raw, edit] = useState('')
  const msg = matchText(useContext(DisplayLanguage))
  const next = feeMinimum(amount, floor, parse(raw))
  if (floor >= amount) return null
  return <details className="fillEstimate">
    <summary>{msg('feeInput')}</summary>
    <small>{msg('feeRatio')}</small>
    <span className="input">
      <input aria-label={msg('feeInput') + ' · ' + coin} inputMode="decimal" placeholder="0"
        value={raw} maxLength={55} onChange={e => edit(e.target.value)} />
      {coin}
    </span>
    {raw && !next && <small role="alert">{msg('feeRefused')}</small>}
    {next && <button type="button" disabled={next === current} onClick={() => apply(next)}>
      {current === next && '✓ '}{msg('applyFloor')} · <bdi dir="ltr">{exact(next)} {coin}</bdi>
    </button>}
  </details>
}
