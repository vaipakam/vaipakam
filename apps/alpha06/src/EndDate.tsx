import { settlementDates, termDays, utcDate } from './planning.ts'

export type DateChoice = { date: string; setDate: (date: string) => void }
export function EndDate({ date, setDate, label }: DateChoice & { label: string }) {
  const now = Date.now()
  const dates = settlementDates(now)
  const index = dates.findIndex((v) => v.date === date) + 1
  const days = termDays(date, now)
  const caption = index ? dates[index - 1].label : date ? 'Custom date' : 'No date selected'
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
        {date && (
          <button type="button" onClick={() => setDate('')}>
            Clear
          </button>
        )}
      </div>
      <input
        type="range"
        min={0}
        max={dates.length}
        step={1}
        value={index}
        aria-label="Common repayment dates"
        aria-valuetext={caption + ' ' + date}
        onChange={(e) => setDate(dates[Number(e.target.value) - 1]?.date ?? '')}
      />

      <div className="milestones">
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
