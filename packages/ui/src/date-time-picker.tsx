import { useEffect, useId, useRef, useState } from 'react'
import { Field } from './controls.js'
import { DatePicker } from './date-picker.js'
import type { MaterialProps } from './material.js'

export type DateTimePickerProps = MaterialProps & {
  label: string
  /** Local wall-clock draft. Either half can be incomplete while the user edits. */
  value: string
  onValueChange: (value: string) => void
  disabled?: boolean
  readOnly?: boolean
  invalid?: boolean
  describedBy?: string
  className?: string
  dateClassName?: string
  timeClassName?: string
  /** Display local time with AM/PM while keeping the value in 24-hour wall-clock form. */
  hourCycle?: 'h12' | 'h23'
}

function display12(time: string) {
  const match = /^(?:[01]\d|2[0-3]):[0-5]\d$/.exec(time)
  if (!match) return time.trimEnd()
  const hour = Number(time.slice(0, 2))
  return `${hour % 12 || 12}:${time.slice(3)} ${hour < 12 ? 'AM' : 'PM'}`
}

function parse12(input: string) {
  const match = /^(1[0-2]|0?[1-9]):([0-5]\d)\s*(am|pm)$/i.exec(input.trim())
  if (!match) return null
  const hour = Number(match[1]) % 12 + (match[3].toLowerCase() === 'pm' ? 12 : 0)
  return `${String(hour).padStart(2, '0')}:${match[2]}`
}

/** Uses the Ovelle calendar and a plain, styled text control for exact minutes. */
export function DateTimePicker({ label, value, onValueChange, disabled, readOnly, invalid, describedBy,
  className, dateClassName, timeClassName, hourCycle = 'h23', ...material }: DateTimePickerProps) {
  const id = useId()
  const [date = '', time = ''] = value.split('T')
  const [draft, setDraft] = useState(() => display12(time))
  const lastEmitted = useRef<string | null>(null)
  useEffect(() => {
    if (value !== lastEmitted.current) setDraft(display12(time))
  }, [value, time])
  const edit = (day: string, clock: string) => {
    const next = day || clock ? `${day}T${clock}` : ''
    lastEmitted.current = next
    onValueChange(next)
  }
  const editClock = (input: string) => {
    if (hourCycle === 'h23') { edit(date, input); return }
    setDraft(input)
    // Keep incomplete or ambiguous input invalid until an explicit AM/PM is entered.
    edit(date, input ? parse12(input) ?? `${input} ` : '')
  }
  return <div className={['ov-date-time', className].filter(Boolean).join(' ')}
    role="group" data-hour-cycle={hourCycle} aria-labelledby={id} aria-describedby={describedBy} data-readonly={readOnly || undefined}>
    <span id={id} className="ov-date-time-label">{label}</span>
    <div className="ov-date-time-fields">
      <DatePicker {...material} className={dateClassName} label={`${label} date`} value={date}
        weekStartsOn={1} disabled={disabled || readOnly} invalid={invalid && !date} onValueChange={day => day ? edit(day, time) : onValueChange('')} />
      <Field {...material} className={timeClassName} wrapperClassName="ov-date-time-clock" label={`${label} time`}
        value={hourCycle === 'h12' ? draft : time} onChange={event => editClock(event.target.value)} placeholder={hourCycle === 'h12' ? 'h:mm AM' : 'HH:MM'}
        maxLength={hourCycle === 'h12' ? 8 : 5} autoComplete="off" aria-invalid={invalid || undefined}
        aria-describedby={[id + '-hint', describedBy].filter(Boolean).join(' ')} disabled={disabled} readOnly={readOnly} />
    </div>
    <span id={id + '-hint'} className="ov-date-time-hint">{hourCycle === 'h12' ? '12-hour local time, for example 2:30 PM.' : '24-hour time, for example 14:30.'}</span>
  </div>
}
