import { Button } from '@ovelle/ui'

function shiftDay(date: Date, days: number) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
}

export function startOfWeek(date = new Date()) {
  return shiftDay(date, -((date.getDay() + 6) % 7))
}

export function endOfWeek(week: Date) {
  return shiftDay(week, 7)
}

type CalendarEntry = { id: string; title: string; startsAt: number; endsAt: number; assigned: number; capacity: number; status: string }

export function ScheduleWeek<T extends CalendarEntry>({ week, entries, selectedId, onWeekChange, onOpen }: {
  week: Date; entries: readonly T[]; selectedId?: string; onWeekChange: (week: Date) => void; onOpen: (entry: T) => void
}) {
  const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
  const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric' })
  const today = new Date().toDateString()
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
  return (
    <div className="workspace-week">
      <div className="workspace-week-toolbar">
        <strong aria-live="polite">{dateFormat.formatRange(week, shiftDay(week, 6))}</strong>
        <div>
          <Button className="workspace-action" size="compact" variant="quiet" onClick={() => onWeekChange(shiftDay(week, -7))}>Previous week</Button>
          <Button className="workspace-action" size="compact" variant="quiet" onClick={() => onWeekChange(shiftDay(week, 7))}>Next week</Button>
        </div>
      </div>
      {entries.length === 0 && <p role="status" className="workspace-week-empty">No shifts scheduled</p>}
      <div className="workspace-week-days" role="region" aria-label="Weekly schedule" tabIndex={0}>
        {Array.from({ length: 7 }, (_, index) => {
          const date = shiftDay(week, index)
          const next = shiftDay(week, index + 1)
          const current = date.toDateString() === today
          const shifts = entries.filter(entry => entry.startsAt < next.getTime() && entry.endsAt > date.getTime())
          return (
            <section key={date.toDateString()} className="workspace-week-day" aria-label={date.toDateString()} data-today={current || undefined}>
              <h2>{dayFormat.format(date)}</h2>
              {shifts.map(entry => <button type="button" key={entry.id} aria-pressed={entry.id === selectedId} data-status={entry.status} onClick={() => onOpen(entry)}>
                <strong>{entry.title}</strong><span>{time.formatRange(entry.startsAt, entry.endsAt)}</span>
                <span>{entry.status === 'draft' ? 'Draft' : `${entry.assigned} of ${entry.capacity} assigned`}</span>
              </button>)}
            </section>
          )
        })}
      </div>
    </div>
  )
}
