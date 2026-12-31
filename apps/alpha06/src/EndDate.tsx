import { Help } from './help/Guide.tsx'
import type { Topic } from './help/topics.ts'
import { durationLabel } from './calendar.ts'
import {DisplayLanguage} from './displayContext.ts'
import {ruleText} from './ruleCopy.ts'
import { useContext, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { Dialog } from './ui.tsx'
import { settlementDates, termDays, utcDate } from './planning.ts'

export type DateChoice = { date: string; setDate: (date: string) => void }
export function EndDate({
  date,
  setDate,
  label,
  topic = 'lending/auto-lend',
  showHelp = false,
  optional = false,
  compact = false,
}: DateChoice & { label: string; optional?: boolean; compact?: boolean; topic?: Topic; showHelp?: boolean }) {
  const [opened, open] = useState(false)
  const locale=useContext(DisplayLanguage)
  const l=ruleText(locale)
  const now = Date.now()
  const dates = settlementDates(now)
  const days = termDays(date, now)
  const caption = dates.find((v) => v.date === date)?.label ?? (date ? 'Custom date' : 'Common dates')
  const short = (day: string) =>
    new Date(day).toLocaleDateString(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return (
    <div className="endDate">
      <span className="dateLabel">{label} · UTC{showHelp && <Help topic={topic}/>}</span>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={label + ' · UTC · ' + (date || l('Choose date'))}
        className="input dateTrigger"
        onClick={() => open(true)}
      >
        <CalendarDays aria-hidden />
        {date
          ? new Date(date).toLocaleDateString(locale, {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
              timeZone: 'UTC',
            })
          : l('Choose date')}
        {days > 0 && <small>{locale === 'en' ? days+'d' : durationLabel(locale, days)}</small>}
      </button>
      {opened && <Calendar topic={topic} date={date} setDate={setDate} close={() => open(false)} />}
      {!compact && <><div className="between">
        <small>{l(caption)}</small>
        {(date || optional) && (
          <button type="button" aria-pressed={optional ? !date : undefined} onClick={() => setDate('')}>
            {optional ? l('Any term') : l('Clear')}
          </button>
        )}
      </div>
      <div className="milestones" role="group" aria-label={l('Common repayment dates')}>
        {dates.map((v) => (
          <button
            type="button"
            key={v.date}
            aria-pressed={date === v.date}
            title={l(v.label) + ' · ' + v.date}
            onClick={() => setDate(v.date)}
          >
            {short(v.date)}
            <small>{l(v.label)}</small>
          </button>
        ))}
      </div>
      </>}
      {Number.isNaN(days) && <small role="alert">{l('Choose a date in the next 365 days.')}</small>}
    </div>
  )
}

export function Calendar({ date, setDate, close, topic }: DateChoice & { topic: Topic; close: () => void }) {
  const locale=useContext(DisplayLanguage)
  const l=ruleText(locale)
  const now = Date.now()
  const min = utcDate(now, 1),
    max = utcDate(now, 365)
  const [month, show] = useState(() => (termDays(date, now) > 0 ? date : min).slice(0, 7))
  const start = new Date(month + '-01T00:00:00Z')
  const offset = (n: number) => utcDate(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + n, 1)).slice(0, 7)
  const count = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate()
  return (
    <Dialog topic={topic} title={l('End date · UTC')} close={close}>
      <div className="monthNav">
        <button
          type="button"
          aria-label={l('Previous month')}
          disabled={month <= min.slice(0, 7)}
          onClick={() => show(offset(-1))}
        >
          {locale==="ar"?<ChevronRight />:<ChevronLeft />}
        </button>
        <strong aria-live="polite">
          {start.toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })}
        </strong>
        <button
          type="button"
          aria-label={l('Next month')}
          disabled={month >= max.slice(0, 7)}
          onClick={() => show(offset(1))}
        >
          {locale==="ar"?<ChevronLeft />:<ChevronRight />}
        </button>
      </div>
      <div className="monthDays">
        {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((day,i) => (
          <small key={day}>{locale==='en'?day:new Date(Date.UTC(2024,0,7+i)).toLocaleDateString(locale,{weekday:'short',timeZone:'UTC'})}</small>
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
      <small>{l('Choose a date 1 to 365 days from today.')}</small>
    </Dialog>
  )
}
