import { useField } from './managementDraft.ts'
import { Help } from './help/Guide.tsx'
import { useState } from 'react'
import type { Intent, State } from './management.ts'
import { localTime } from './waitTime.ts'
import { exact, parse, pct } from './model.ts'
import { instructionTimes } from './positionRules.ts'
export function SalePermission({ s, review }: { s: State; review: (i: Intent) => void }) {
  const [price, set] = useField('instructionPrice'),
    [modeText, mode] = useField('instructionMode', '1'),
    [delay, wait] = useField('delay', '0'),
    [hours, duration] = useField('duration'),
    [agree, consent] = useState(false)
  const kind = Number(modeText)
  const priceBps = kind === 1 ? 10000n : parse(price, 2)
  const row = s.instruction
  if (!row) return <small>Standing sale instructions unavailable on this network or at this block.</small>
  const [rule, live] = row
  let times, reason
  try {
    times = instructionTimes(delay, hours, s.at, s.dates![2])
  } catch (e) {
    reason = (e as Error).message
  }
  return (
    <details>
      <summary>
        Standing sale instruction
        <small>
          {!rule.kind
            ? 'Off'
            : live
              ? 'Permission active'
              : rule.earliest > s.at
                ? 'Scheduled or inactive'
                : 'Inactive'}
        </small>
      </summary>
      {rule.kind !== 0 && (
        <section>
          <strong>
            {rule.kind === 1 ? 'Outstanding principal' : pct(rule.priceBps) + ' of outstanding principal'}
          </strong>
          <small>
            {rule.earliest ? localTime(rule.earliest) : 'Immediate start'} – {localTime(rule.validUntil)}
          </small>
          <button onClick={() => review({ kind: 'clearRule' })}>Review clearing</button>
        </section>
      )}
      {s.at < s.dates![2] && (
        <section onChange={() => consent(false)}>
          <small>
            <Help topic="lending/instruction" />
            Anyone can run the sale against an eligible slot, without another signature from you. No automated service
            currently runs these instructions. No sale is assured.
          </small>
          <label>
            Sale terms
            <select value={kind} onChange={(e) => mode(e.target.value)}>
              <option value={1}>Principal at takeover</option>
              <option value={2}>Exact percentage at sale</option>
            </select>
          </label>
          {kind === 2 && (
            <label>
              Percentage of outstanding principal (%)
              <input value={price} onChange={(e) => set(e.target.value)} inputMode="decimal" />
            </label>
          )}
          <label>
            Start delay in hours · 0 starts at confirmation
            <input inputMode="numeric" value={delay} onChange={(e) => wait(e.target.value)} />
          </label>
          <label>
            Duration in hours
            <input inputMode="numeric" value={hours} onChange={(e) => duration(e.target.value)} />
          </label>
          {priceBps > 0n && priceBps <= 10000n ? (
            <small>
              At current principal · {exact((s.loan.principal * priceBps + 9999n) / 10000n)} {s.p.pair.coin} to your
              vault. This is an exact price. A repayment can reduce it.
            </small>
          ) : (
            <small>Enter a percentage above zero and up to 100%.</small>
          )}
          <small>
            {times
              ? (times.earliest ? 'Starts ' + localTime(times.earliest) : 'From confirmation') +
                ' · Ends ' +
                localTime(times.end)
              : reason}
          </small>
        </section>
      )}
      {times && priceBps > 0n && priceBps <= 10000n && (
        <section>
          <label>
            <input type="checkbox" checked={agree} onChange={(e) => consent(e.target.checked)} />I authorize a sale
            without further approval. This replaces any earlier instruction.
          </label>
          <button
            disabled={!agree}
            onClick={() => review({ kind: 'setRule', mode: kind, price, consent: agree, ...times })}
          >
            Review instruction
          </button>
        </section>
      )}
    </details>
  )
}
