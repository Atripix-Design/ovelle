import { useEffect, useId, useState } from 'react'
import { AnchoredDialog, Button, DateTimePicker, Field } from '@ovelle/ui'
import { localDateTime, localDateTimeMs } from './schedule-dates'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'
import type { Scope, Shift } from './WorkspaceRecords'

export type CalendarShiftSelection =
  | { kind: 'edit'; item: Shift; anchor: HTMLButtonElement }
  | { kind: 'create'; day: Date; anchor: HTMLButtonElement }

function timeOnDay(day: Date, hour: number) {
  const value = new Date(day)
  return value.setHours(hour, 0, 0, 0)
}

export function ScheduleQuickEdit({ selection, location, scope, request, onSaved, onDismiss, onRoster, onDraft, onBusyChange }: {
  selection: CalendarShiftSelection; location: string; scope: Scope; request: (input: unknown) => Promise<unknown>
  onSaved: (item: Shift, message?: string) => void; onDismiss: () => void; onRoster: (item: Shift) => void; onDraft: (item: Shift) => void; onBusyChange: (busy: boolean) => void
}) {
  const messageId = useId()
  const item = selection.kind === 'edit' ? selection.item : null
  const [title, setTitle] = useState(item?.title ?? '')
  const [titleVisited, setTitleVisited] = useState(false)
  const [start, setStart] = useState(() => localDateTime(selection.kind === 'edit' ? selection.item.startsAt : timeOnDay(selection.day, 9)))
  const [end, setEnd] = useState(() => localDateTime(selection.kind === 'edit' ? selection.item.endsAt : timeOnDay(selection.day, 10)))
  const [capacity, setCapacity] = useState(String(item?.capacity ?? 1))
  const [repeatCount, setRepeatCount] = useState('1')
  const { busy, error, retry, send } = useWorkspaceCommand(request)
  useEffect(() => { onBusyChange(busy); return () => onBusyChange(false) }, [busy, onBusyChange])
  const draft = !item || item.status === 'draft'
  const editable = !item || item.canEdit === 1
  const movable = !item || editable && item.canMove === 1
  const locked = busy || Boolean(retry)
  const startsAt = item && start === localDateTime(item.startsAt) ? item.startsAt : localDateTimeMs(start)
  const endsAt = item && end === localDateTime(item.endsAt) ? item.endsAt : localDateTimeMs(end)
  const seats = Number(capacity), count = Number(repeatCount)
  const changed = !item || title.trim() !== item.title || startsAt !== item.startsAt || endsAt !== item.endsAt || seats !== item.capacity
  const needsTitle = title.trim().length === 0
  const titleMessage = editable && needsTitle ? 'A title is required.' : undefined
  const timeIssue = !Number.isSafeInteger(startsAt) || startsAt < 0 ? { field: 'start', message: 'Choose a valid start date and time.' }
    : !Number.isSafeInteger(endsAt) ? { field: 'end', message: 'Choose a valid end date and time, such as 17:00.' }
    : endsAt <= startsAt ? { field: 'end', message: 'End must be after the start.' }
    : item && !draft && (startsAt !== item.startsAt || endsAt !== item.endsAt) && startsAt <= Date.now() ? { field: 'start', message: 'Choose a start time in the future.' }
    : null
  const minimumCapacity = item ? 0 : 1
  const valid = !needsTitle && !timeIssue && capacity !== '' && Number.isSafeInteger(seats) && seats >= minimumCapacity && seats <= 100000 &&
    (!!item || (Number.isInteger(count) && count >= 1 && count <= 12 && (count === 1 || startsAt > Date.now())))
  const canRescheduleSeries = !!item?.seriesId && draft && movable && item.startsAt > Date.now()
  const rescheduleTimes = !!item && (startsAt !== item.startsAt || endsAt !== item.endsAt) &&
    title.trim() === item.title && seats === item.capacity && start.slice(0, 10) === localDateTime(item.startsAt).slice(0, 10)
  const save = () => {
    if (!editable || !changed || !valid || locked) return
    const next = { title: title.trim(), startsAt, endsAt, capacity: seats }
    if (!item) {
      const input = count > 1 ? { ...scope, ...next, count, operation: 'createShiftSeries' }
        : { ...scope, ...next, operation: 'createOccurrence' }
      void send<{ id: string; seriesId?: string }>(input, result =>
        onSaved({ ...next, id: result.id, seriesId: result.seriesId, status: 'draft', assigned: 0, held: 0, canEdit: 1, canMove: 1 },
          result.seriesId ? `${count} weekly drafts created` : undefined))
      return
    }
    void send({ ...scope, ...next, operation: 'updateOccurrence', occurrenceId: item.id,
      expectedTitle: item.title, expectedStartsAt: item.startsAt, expectedEndsAt: item.endsAt, expectedCapacity: item.capacity },
    () => onSaved({ ...item, ...next }))
  }
  const rescheduleSeries = () => {
    if (!item || !canRescheduleSeries || !rescheduleTimes || !valid || locked) return
    void send<{ affected: number }>({ ...scope, operation: 'rescheduleShiftSeries', seriesId: item.seriesId, occurrenceId: item.id,
      startsAt, endsAt, expectedStartsAt: item.startsAt, expectedEndsAt: item.endsAt },
    result => onSaved({ ...item, startsAt, endsAt }, result.affected === 1 ? 'Shift updated' : `${result.affected} weekly drafts updated`))
  }
  return <AnchoredDialog anchor={selection.anchor} title={!item ? 'New shift' : editable ? 'Edit shift' : 'Shift details'} busy={busy} onDismiss={onDismiss}
    className="schedule-editor-popover" contentClassName="schedule-editor-content">
    {dismiss => <>
      <p className="schedule-editor-context">{location}{item && draft && ' · Draft'}</p>
      <form onSubmit={event => { event.preventDefault(); save() }}>
        <Field label="Shift title" value={title} onChange={event => setTitle(event.target.value)} maxLength={200}
          onBlur={() => setTitleVisited(true)} hint={titleVisited ? undefined : titleMessage} error={titleVisited ? titleMessage : undefined}
          aria-required={editable || undefined} readOnly={!editable} disabled={locked} data-dialog-initial-focus={editable || undefined} />
        <DateTimePicker label="Starts" value={start} onValueChange={setStart} readOnly={!movable} disabled={locked}
          invalid={timeIssue?.field === 'start' || undefined} describedBy={timeIssue?.field === 'start' ? messageId : undefined} />
        <DateTimePicker label="Ends" value={end} onValueChange={setEnd} readOnly={!movable} disabled={locked}
          invalid={timeIssue?.field === 'end' || undefined} describedBy={timeIssue?.field === 'end' ? messageId : undefined} />
        {timeIssue && <p id={messageId} role="status" className="schedule-editor-error">{timeIssue.message}</p>}
        {draft && editable ? <Field label="Volunteer capacity" type="number" min={minimumCapacity} max="100000"
          value={capacity} onChange={event => setCapacity(event.target.value)} disabled={locked} />
          : item && <p className="schedule-editor-context">{item.capacity} places · {item.assigned} assigned{item.held > 0 && ` · ${item.held} held`}</p>}
        {!item && <Field label="Weekly occurrences" type="number" min={1} max={12} value={repeatCount}
          hint="Includes the first shift." onChange={event => setRepeatCount(event.target.value)} disabled={locked} />}
        {editable && !movable && !draft && <p className="schedule-editor-context">Dates and times are locked once a shift starts or volunteers commit.</p>}
        {canRescheduleSeries && <>
          <Button type="button" variant="secondary" size="compact" disabled={locked || !valid || !rescheduleTimes}
            onClick={rescheduleSeries}>Save times for this and later drafts</Button>
          <p className="schedule-editor-context">Series edits keep each date and require future drafts without roster activity.</p>
        </>}
        <WorkspaceCommandError error={error} retry={retry} />
        <div className="schedule-editor-actions">
          {item && (draft ? editable && <Button type="button" variant="quiet" size="compact" disabled={locked} onClick={() => onDraft(item)}>Roles</Button>
            : <Button type="button" variant="quiet" size="compact" disabled={locked} onClick={() => onRoster(item)}>Roster</Button>)}
          <span />
          <Button type="button" variant="secondary" size="compact" disabled={busy} onClick={dismiss}>{editable ? 'Cancel' : 'Close'}</Button>
          {editable && <Button className="schedule-editor-save" type="submit" size="compact" state={busy ? 'loading' : 'default'}
            aria-label={busy ? item ? 'Saving shift' : 'Creating draft' : undefined}
            disabled={locked || !changed || !valid}>{item ? 'Save changes' : count > 1 ? 'Create weekly drafts' : 'Create draft'}</Button>}
        </div>
      </form>
    </>}
  </AnchoredDialog>
}
