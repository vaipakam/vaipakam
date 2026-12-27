import {DisplayLanguage} from './displayContext.ts'
import {lenderText} from './lenderCopy.ts'
import { useField } from './managementDraft.ts'
import { Help } from './help/Guide.tsx'
import { useContext, useState } from 'react'
import type { Intent, State } from './management.ts'
import { localTime } from './waitTime.ts'
import { exact, parse, pct } from './model.ts'
import { instructionTimes } from './positionRules.ts'
export function SalePermission({ s, review }: { s: State; review: (i: Intent) => void }) {
  const locale = useContext(DisplayLanguage)
  const l = lenderText(locale)
  const [price, set] = useField('instructionPrice'),
    [modeText, mode] = useField('instructionMode', '1'),
    [delay, wait] = useField('delay', '0'),
    [hours, duration] = useField('duration'),
    [agree, consent] = useState(false)
  const kind = Number(modeText)
  const priceBps = kind === 1 ? 10000n : parse(price, 2)
  const row = s.instruction
  if (!row) return <small>{l('Standing sale instructions unavailable on this network or at this block.')}</small>
  const [rule, live] = row
  let times, reason
  try {
    times = instructionTimes(delay, hours, s.at, s.dates![2])
  } catch (e) {
    reason = l((e as Error).message)
  }
  return (
    <details>
      <summary>
        {l('Standing sale instruction')}
        <small>
          {!rule.kind
            ? l('Off')
            : live
              ? l('Permission active')
              : rule.earliest > s.at
                ? l('Scheduled or inactive')
                : l('Inactive')}
        </small>
      </summary>
      {rule.kind !== 0 && (
        <section>
          <strong>
            {rule.kind === 1 ? l('Outstanding principal') : pct(rule.priceBps) + ' · ' + l('Outstanding principal')}
          </strong>
          <small>
            {rule.earliest ? localTime(rule.earliest, locale) : l('Immediate start')} – {localTime(rule.validUntil, locale)}
          </small>
          <button onClick={() => review({ kind: 'clearRule' })}>{l('Review clearing')}</button>
        </section>
      )}
      {s.at < s.dates![2] && (
        <section onChange={() => consent(false)}>
          <small>
            <Help topic="lending/instruction" />
            {l('Anyone can run the sale against an eligible slot, without another signature from you. No automated service currently runs these instructions. No sale is assured.')}
          </small>
          <label>
            {l('Sale terms')}
            <select value={kind} onChange={(e) => mode(e.target.value)}>
              <option value={1}>{l('Principal at takeover')}</option>
              <option value={2}>{l('Exact percentage at sale')}</option>
            </select>
          </label>
          {kind === 2 && (
            <label>
              {l('Percentage of outstanding principal (%)')}
              <input value={price} onChange={(e) => set(e.target.value)} inputMode="decimal" />
            </label>
          )}
          <label>
            {l('Start delay in hours · 0 starts at confirmation')}
            <input inputMode="numeric" value={delay} onChange={(e) => wait(e.target.value)} />
          </label>
          <label>
            {l('Duration in hours')}
            <input inputMode="numeric" value={hours} onChange={(e) => duration(e.target.value)} />
          </label>
          {priceBps > 0n && priceBps <= 10000n ? (
            <small>
              {l('At current principal')} · {exact((s.loan.principal * priceBps + 9999n) / 10000n)} {s.p.pair.coin} · {l('To your vault. This is an exact price. A repayment can reduce it.')}
            </small>
          ) : (
            <small>{l('Enter a percentage above zero and up to 100%.')}</small>
          )}
          <small>
            {times
              ? (times.earliest ? l('Starts') + ' ' + localTime(times.earliest, locale) : l('From confirmation')) +
                ' · ' + l('Ends') + ' ' +
                localTime(times.end, locale)
              : reason}
          </small>
        </section>
      )}
      {times && priceBps > 0n && priceBps <= 10000n && (
        <section>
          <label>
            <input type="checkbox" checked={agree} onChange={(e) => consent(e.target.checked)} />{l('I authorize a sale without further approval. This replaces any earlier instruction.')}
          </label>
          <button
            disabled={!agree}
            onClick={() => review({ kind: 'setRule', mode: kind, price, consent: agree, ...times })}
          >
            {l('Review instruction')}
          </button>
        </section>
      )}
    </details>
  )
}
