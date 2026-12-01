import { useId } from 'react'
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
}

/** Uses the Ovelle calendar and a plain, styled text control for exact minutes. */
export function DateTimePicker({ label, value, onValueChange, disabled, readOnly, invalid, describedBy,
  className, dateClassName, timeClassName, ...material }: DateTimePickerProps) {
  const id = useId()
  const [date = '', time = ''] = value.split('T')
  const edit = (day: string, clock: string) => onValueChange(day || clock ? `${day}T${clock}` : '')
  return <div className={['ov-date-time', className].filter(Boolean).join(' ')}
    role="group" aria-labelledby={id} aria-describedby={describedBy} data-readonly={readOnly || undefined}>
    <span id={id} className="ov-date-time-label">{label}</span>
    <div className="ov-date-time-fields">
      <DatePicker {...material} className={dateClassName} label={`${label} date`} value={date}
        weekStartsOn={1} disabled={disabled || readOnly} invalid={invalid && !date} onValueChange={day => day ? edit(day, time) : onValueChange('')} />
      <Field {...material} className={timeClassName} wrapperClassName="ov-date-time-clock" label={`${label} time`}
        value={time} onChange={event => edit(date, event.target.value)} placeholder="HH:MM"
        maxLength={5} autoComplete="off" aria-invalid={invalid || undefined}
        aria-describedby={[id + '-hint', describedBy].filter(Boolean).join(' ')} disabled={disabled} readOnly={readOnly} />
    </div>
    <span id={id + '-hint'} className="ov-date-time-hint">24-hour time, for example 14:30.</span>
  </div>
}
