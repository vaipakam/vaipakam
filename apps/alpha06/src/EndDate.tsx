import { useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { Dialog } from './ui.tsx'
import { settlementDates, termDays, utcDate } from './planning.ts'

export type DateChoice = { date: string; setDate: (date: string) => void }
export function EndDate({
  date,
  setDate,
  label,
  optional = false,
}: DateChoice & { label: string; optional?: boolean }) {
  const [opened, open] = useState(false)
  const now = Date.now()
  const dates = settlementDates(now)
  const days = termDays(date, now)
  const caption = dates.find((v) => v.date === date)?.label ?? (date ? 'Custom date' : 'Common dates')
  const short = (day: string) =>
    new Date(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return (
    <div className="endDate">
      <span className="dateLabel">{label} · UTC</span>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={label + ' · UTC · ' + (date || 'Choose date')}
        className="input dateTrigger"
        onClick={() => open(true)}
      >
        <CalendarDays aria-hidden />
        {date
          ? new Date(date).toLocaleDateString('en-US', {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
              timeZone: 'UTC',
            })
          : 'Choose date'}
        {days > 0 && <small>{days}d</small>}
      </button>
      {opened && <Calendar date={date} setDate={setDate} close={() => open(false)} />}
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

function Calendar({ date, setDate, close }: DateChoice & { close: () => void }) {
  const now = Date.now()
  const min = utcDate(now, 1),
    max = utcDate(now, 365)
  const [month, show] = useState(() => (termDays(date, now) > 0 ? date : min).slice(0, 7))
  const start = new Date(month + '-01T00:00:00Z')
  const offset = (n: number) => utcDate(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + n, 1)).slice(0, 7)
  const count = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate()
  return (
    <Dialog topic="markets/terms" title="End date · UTC" close={close}>
      <div className="monthNav">
        <button
          type="button"
          aria-label="Previous month"
          disabled={month <= min.slice(0, 7)}
          onClick={() => show(offset(-1))}
        >
          <ChevronLeft />
        </button>
        <strong aria-live="polite">
          {start.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}
        </strong>
        <button
          type="button"
          aria-label="Next month"
          disabled={month >= max.slice(0, 7)}
          onClick={() => show(offset(1))}
        >
          <ChevronRight />
        </button>
      </div>
      <div className="monthDays">
        {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((day) => (
          <small key={day}>{day}</small>
        ))}
        {Array.from({ length: count }, (_, i) => {
          const day = utcDate(start.getTime(), i)
          return (
            <button
              key={day}
              type="button"
              style={i === 0 ? { gridColumnStart: start.getUTCDay() + 1 } : undefined}
              aria-label={day}
              aria-pressed={day === date}
              disabled={day < min || day > max}
              onClick={() => {
                setDate(day)
                close()
              }}
            >
              {i + 1}
            </button>
          )
        })}
      </div>
      <small>Choose a date 1 to 365 days from today.</small>
    </Dialog>
  )
}
