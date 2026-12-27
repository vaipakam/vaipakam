import {useDisplayText} from "./displayContext.ts"
import { tokenSteps } from './range.ts'
import { exact, parse } from './model.ts'

// Use integer basis points and days directly. Token ranges use percentages so even
// the last wei is reachable at 100% without converting a balance to a float.
export function Slider({
  label,
  value,
  set,
  max,
  unit = 'tokens',
  disabled = false,
  partial = false,
  min = 1n,
}: {
  label: string
  value: string
  set: (s: string) => void
  max: bigint
  unit?: 'tokens' | 'days' | '%'
  disabled?: boolean
  partial?: boolean
  min?: bigint
}) {
  const t=useDisplayText()
  const tokens = unit === 'tokens'
  if (max <= 0n) return null
  const steps = tokens ? tokenSteps(max, min, partial) : undefined
  if (tokens && !steps) return null
  const end = steps?.last ?? Number(max)
  const n = parse(value, tokens ? 18 : unit === '%' ? 2 : 0)
  const start = steps?.first ?? 1
  if (start >= end) return null
  const pos = Math.min(end, Math.max(start, steps?.position(n) ?? Number(n)))
  const format = (i: number) => (steps ? exact(steps.amount(i)) : unit === '%' ? String(i / 100) : String(i))
  const text = (i: number) => (tokens ? i + '%' : format(i) + (unit === '%' ? '%' : ' '+t('days')))
  return (
    <div className="slider">
      <input
        type="range"
        min={start}
        max={end}
        step={1}
        value={pos}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={text(pos) + (tokens ? ' · ' + format(pos) : '')}
        onChange={(e) => set(format(Number(e.target.value)))}
      />
      <small>{text(start)}</small>
      <small>{label}</small>
      <small>{text(end)}</small>
    </div>
  )
}
