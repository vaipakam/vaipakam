import {Help} from "./help/Guide.tsx"
import { useState } from 'react'
import { exact, parse } from './model.ts'
import { positionAmount, positionEstimate, healthTextAtOpen } from './ltv.ts'
export function PositionTarget({
  adding,
  token,
  hf,
  base,
  size,
  amount,
  set,
  busy,
  available,
}: {
  adding: boolean
  token: string
  hf?: bigint
  base?: bigint
  size: bigint
  amount: bigint
  set: (s: string) => void
  busy: boolean
  available?: bigint
}) {
  const [target, enter] = useState('')
  if (!hf || !base || hf === (1n << 256n) - 1n) return <small>Health estimate unavailable</small>
  const n = positionAmount(adding, base, size, parse(target))
  return (
    <section className="draftRisk positionTarget">
      <strong>Current health {healthTextAtOpen(hf)} <Help topic="borrowing/adjust"/></strong>
      {amount > 0n && <span>Estimated after · {healthTextAtOpen(positionEstimate(adding, base, size, amount))}</span>}
      <label>
        Target health factor
        <span className="input">
          <input inputMode="decimal" value={target} disabled={busy} onChange={(e) => enter(e.target.value)} />
        </span>
      </label>
      {target &&
        (!n ? (
          <small>No positive {adding ? 'addition' : 'partial payment'} for this target.</small>
        ) : available !== undefined && n > available ? (
          <small>Amount exceeds available funds.</small>
        ) : (
          <button type="button" disabled={busy} onClick={() => set(exact(n))}>
            Set {adding ? 'extra collateral' : 'principal payment'} to {exact(n)} {token}
          </button>
        ))}
      <small>
        Estimate at unchanged prices.{' '}
        {adding
          ? 'Debt can change before confirmation.'
          : 'Assumes accrued interest is paid. Review includes interest, fees and payment limits.'}
      </small>
    </section>
  )
}
