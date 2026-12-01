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
  onSaved: (item: Shift) => void; onDismiss: () => void; onRoster: (item: Shift) => void; onDraft: (item: Shift) => void; onBusyChange: (busy: boolean) => void
}) {
  const messageId = useId()
  const item = selection.kind === 'edit' ? selection.item : null
  const [title, setTitle] = useState(item?.title ?? '')
  const [start, setStart] = useState(() => localDateTime(selection.kind === 'edit' ? selection.item.startsAt : timeOnDay(selection.day, 9)))
  const [end, setEnd] = useState(() => localDateTime(selection.kind === 'edit' ? selection.item.endsAt : timeOnDay(selection.day, 10)))
  const [capacity, setCapacity] = useState(String(item?.capacity ?? 1))
  const { busy, error, retry, send } = useWorkspaceCommand(request)
  useEffect(() => { onBusyChange(busy); return () => onBusyChange(false) }, [busy, onBusyChange])
  const draft = !item || item.status === 'draft'
  const editable = !item || item.canEdit === 1
  const movable = !item || editable && item.canMove === 1
  const locked = busy || Boolean(retry)
  const startsAt = item && start === localDateTime(item.startsAt) ? item.startsAt : localDateTimeMs(start)
  const endsAt = item && end === localDateTime(item.endsAt) ? item.endsAt : localDateTimeMs(end)
  const seats = Number(capacity)
  const changed = !item || title.trim() !== item.title || startsAt !== item.startsAt || endsAt !== item.endsAt || seats !== item.capacity
  const timeIssue = !Number.isSafeInteger(startsAt) || startsAt < 0 ? { field: 'start', message: 'Choose a valid start date and time.' }
    : !Number.isSafeInteger(endsAt) || endsAt <= startsAt ? { field: 'end', message: 'End must be after the start.' }
    : item && !draft && (startsAt !== item.startsAt || endsAt !== item.endsAt) && startsAt <= Date.now() ? { field: 'start', message: 'Choose a start time in the future.' }
    : null
  const minimumCapacity = item ? 0 : 1
  const valid = title.trim().length > 0 && !timeIssue && capacity !== '' && Number.isSafeInteger(seats) && seats >= minimumCapacity && seats <= 100000
  const save = () => {
    if (!editable || !changed || !valid || locked) return
    const next = { title: title.trim(), startsAt, endsAt, capacity: seats }
    if (!item) {
      void send<{ id: string }>({ ...scope, ...next, operation: 'createOccurrence' }, result =>
        onSaved({ ...next, id: result.id, status: 'draft', assigned: 0, held: 0, canEdit: 1, canMove: 1 }))
      return
    }
    void send({ ...scope, ...next, operation: 'updateOccurrence', occurrenceId: item.id,
      expectedTitle: item.title, expectedStartsAt: item.startsAt, expectedEndsAt: item.endsAt, expectedCapacity: item.capacity },
    () => onSaved({ ...item, ...next }))
  }
  return <AnchoredDialog anchor={selection.anchor} title={!item ? 'New shift' : editable ? 'Edit shift' : 'Shift details'} busy={busy} onDismiss={onDismiss}
    className="schedule-editor-popover" contentClassName="schedule-editor-content">
    {dismiss => <>
      <p className="schedule-editor-context">{location}{item && draft && ' · Draft'}</p>
      <form onSubmit={event => { event.preventDefault(); save() }}>
        <Field label="Shift title" value={title} placeholder={item ? undefined : 'Enter a shift title'} onChange={event => setTitle(event.target.value)} maxLength={200}
          readOnly={!editable} disabled={locked} data-dialog-initial-focus={editable || undefined} />
        <DateTimePicker label="Starts" value={start} onValueChange={setStart} readOnly={!movable} disabled={locked}
          invalid={timeIssue?.field === 'start' || undefined} describedBy={timeIssue?.field === 'start' ? messageId : undefined} />
        <DateTimePicker label="Ends" value={end} onValueChange={setEnd} readOnly={!movable} disabled={locked}
          invalid={timeIssue?.field === 'end' || undefined} describedBy={timeIssue?.field === 'end' ? messageId : undefined} />
        {timeIssue && <p id={messageId} role="status" className="schedule-editor-error">{timeIssue.message}</p>}
        {draft && editable ? <Field label="Volunteer capacity" type="number" min={minimumCapacity} max="100000"
          value={capacity} onChange={event => setCapacity(event.target.value)} disabled={locked} />
          : item && <p className="schedule-editor-context">{item.capacity} places · {item.assigned} assigned{item.held > 0 && ` · ${item.held} held`}</p>}
        {editable && !movable && !draft && <p className="schedule-editor-context">Dates and times are locked once a shift starts or volunteers commit.</p>}
        <WorkspaceCommandError error={error} retry={retry} />
        <div className="schedule-editor-actions">
          {item && (draft ? editable && <Button type="button" variant="quiet" size="compact" disabled={locked} onClick={() => onDraft(item)}>Roles</Button>
            : <Button type="button" variant="quiet" size="compact" disabled={locked} onClick={() => onRoster(item)}>Roster</Button>)}
          <span />
          <Button type="button" variant="secondary" size="compact" disabled={busy} onClick={dismiss}>{editable ? 'Cancel' : 'Close'}</Button>
          {editable && <Button className="schedule-editor-save" type="submit" size="compact" state={busy ? 'loading' : 'default'}
            aria-label={busy ? item ? 'Saving shift' : 'Creating draft' : undefined} disabled={locked || !changed || !valid}>{item ? 'Save changes' : 'Create draft'}</Button>}
        </div>
      </form>
    </>}
  </AnchoredDialog>
}
