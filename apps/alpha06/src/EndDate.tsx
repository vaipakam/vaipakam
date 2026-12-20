import { settlementDates, termDays, utcDate } from './planning.ts'

export type DateChoice = { date: string; setDate: (date: string) => void }
export function EndDate({
  date,
  setDate,
  label,
  optional = false,
}: DateChoice & { label: string; optional?: boolean }) {
  const now = Date.now()
  const dates = settlementDates(now)
  const days = termDays(date, now)
  const caption = dates.find((v) => v.date === date)?.label ?? (date ? 'Custom date' : 'Common dates')
  const short = (day: string) =>
    new Date(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return (
    <div className="endDate">
      <label>
        {label} · UTC
        <span className="input">
          <input
            type="date"
            min={utcDate(now, 1)}
            max={utcDate(now, 365)}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          {days > 0 && <small>{days}d</small>}
        </span>
      </label>
      <div className="between">
        <small>{caption}</small>
        {(date || optional) && (
          <button type="button" aria-pressed={optional ? !date : undefined} onClick={() => setDate('')}>
            {optional ? 'Any term' : 'Clear'}
          </button>
        )}
      </div>
      <div className="milestones" role="group" aria-label="Common repayment dates">
        {dates.map((v) => (
          <button
            type="button"
            key={v.date}
            aria-pressed={date === v.date}
            title={v.label + ' · ' + v.date}
            onClick={() => setDate(v.date)}
          >
            {short(v.date)}
            <small>{v.label}</small>
          </button>
        ))}
      </div>
      {Number.isNaN(days) && <small role="alert">Choose a date in the next 365 days.</small>}
    </div>
  )
}
