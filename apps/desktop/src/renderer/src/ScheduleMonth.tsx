import { Button } from '@ovelle/ui'
import type { ReactNode } from 'react'
import { monthGrid, shiftDay, shiftMonth, startOfMonth } from './schedule-dates'
import type { Shift } from './WorkspaceRecords'

const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' })
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' })
const fullDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

export function ScheduleMonthToolbar({ month, onMonthChange, view, onViewChange, disabled }: {
  month: Date; onMonthChange: (date: Date) => void; view: 'month' | 'agenda'; disabled?: boolean; onViewChange: (view: 'month' | 'agenda') => void
}) {
  const arrow = (step: -1 | 1) => <Button className="schedule-chevron" size="compact" variant="quiet"
    disabled={disabled} aria-label={step < 0 ? 'Previous month' : 'Next month'} onClick={() => onMonthChange(shiftMonth(month, step))}>
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d={step < 0 ? 'M10 3 5 8l5 5' : 'm6 3 5 5-5 5'} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </Button>
  return <div className="schedule-month-toolbar">
    <Button className="schedule-today" size="compact" variant="quiet" disabled={disabled} onClick={() => onMonthChange(startOfMonth())}>Today</Button>
    <div className="schedule-period" role="group" aria-label="Month navigation">
      {arrow(-1)}
      <h2 aria-live="polite">{monthLabel.format(month)}</h2>
      {arrow(1)}
    </div>
    <div className="workspace-view-switch" role="group" aria-label="Calendar display">
      <Button size="compact" variant={view === 'month' ? 'secondary' : 'quiet'} disabled={disabled} aria-pressed={view === 'month'} onClick={() => onViewChange('month')}>Month</Button>
      <Button size="compact" variant={view === 'agenda' ? 'secondary' : 'quiet'} disabled={disabled} aria-pressed={view === 'agenda'} onClick={() => onViewChange('agenda')}>Agenda</Button>
    </div>
  </div>
}

export function ScheduleMonth({ month, entries, anchor, onOpen, onAdd, children }: {
  month: Date; entries: readonly Shift[]; anchor?: HTMLElement; onOpen: (entry: Shift, anchor: HTMLButtonElement) => void
  onAdd?: (date: Date, anchor: HTMLButtonElement) => void; children?: ReactNode
}) {
  const weeks = monthGrid(month)
  const today = new Date().toDateString()
  let activeDays = 0
  return <div className="schedule-month">
    <div className="schedule-month-scroll" role="region" aria-label="Monthly schedule" tabIndex={0}>
      <table aria-label={monthLabel.format(month)}>
        <thead><tr>{weeks[0].map(date => <th scope="col" key={date.getDay()}>{weekday.format(date)}</th>)}</tr></thead>
        <tbody>{weeks.map(week => <tr key={week[0].getTime()}>{week.map(date => {
          const inMonth = date.getMonth() === month.getMonth()
          const from = date.getTime(), until = shiftDay(date, 1).getTime()
          const shifts = inMonth ? entries.filter(item => item.startsAt < until && item.endsAt > from) : []
          const current = date.toDateString() === today
          const dateKey = localDateKey(date), dateLabel = fullDate.format(date)
          if (shifts.length) activeDays += 1
          return <td key={date.getTime()} data-outside={!inMonth || undefined}>
            <time className="schedule-date" dateTime={dateKey} aria-label={dateLabel} aria-current={current ? 'date' : undefined}>{date.getDate()}</time>
            {/* The day target and chips are siblings so a chip never starts a new shift. */}
            {onAdd && <button className="schedule-add-day" type="button" data-calendar-day={dateKey}
              aria-label={`Add shift on ${dateLabel}`} aria-haspopup="dialog" aria-expanded={anchor?.dataset.calendarDay === dateKey}
              onClick={event => onAdd(date, event.currentTarget)}>
              <span className="schedule-add-day-icon">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M8 3.5v9m-4.5-4.5h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              </span>
            </button>}
            {shifts.map(item => {
              const key = `${date.getTime()}:${item.id}`
              const expanded = anchor?.dataset.calendarEntry === key
              return <button className="schedule-entry" type="button" key={item.id} data-calendar-entry={key} data-status={item.status}
                aria-haspopup="dialog" aria-expanded={expanded} aria-label={`${item.title}, ${dateLabel}, ${time.format(item.startsAt)}${item.status === 'draft' ? ', draft' : ''}`}
                onClick={event => onOpen(item, event.currentTarget)}>
                <strong title={item.title}>{item.title}</strong>
                <span>{item.startsAt < date.getTime() ? 'Continues' : time.format(item.startsAt)}{item.status === 'draft' && ' · Draft'}</span>
              </button>
            })}
          </td>
        })}</tr>)}</tbody>
      </table>
    </div>
    <div className="schedule-month-footer">
      <span>{activeDays === 0 ? 'No shifts scheduled this month' : `${activeDays} scheduled ${activeDays === 1 ? 'day' : 'days'}`}</span>
      {children}
    </div>
  </div>
}

function localDateKey(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(value => String(value).padStart(2, '0')).join('-')
}
