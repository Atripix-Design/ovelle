import { useEffect, useId, useState } from 'react'
import { AnchoredDialog, Button, Field } from '@ovelle/ui'
import { localDateTime } from './schedule-dates'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'
import type { Scope, Shift } from './WorkspaceRecords'

export function ScheduleQuickEdit({ item, anchor, location, scope, request, onSaved, onDismiss, onRoster, onDraft, onBusyChange }: {
  item: Shift; anchor: HTMLElement; location: string; scope: Scope; request: (input: unknown) => Promise<unknown>
  onSaved: (item: Shift) => void; onDismiss: () => void; onRoster: () => void; onDraft: () => void; onBusyChange: (busy: boolean) => void
}) {
  const messageId = useId()
  const [title, setTitle] = useState(item.title)
  const [start, setStart] = useState(localDateTime(item.startsAt))
  const [end, setEnd] = useState(localDateTime(item.endsAt))
  const [capacity, setCapacity] = useState(String(item.capacity))
  const { busy, error, retry, send } = useWorkspaceCommand(request)
  useEffect(() => { onBusyChange(busy); return () => onBusyChange(false) }, [busy, onBusyChange])
  const draft = item.status === 'draft'
  const editable = item.canEdit === 1
  const movable = editable && item.canMove === 1
  const locked = busy || Boolean(retry)
  const startsAt = start === localDateTime(item.startsAt) ? item.startsAt : new Date(start).getTime()
  const endsAt = end === localDateTime(item.endsAt) ? item.endsAt : new Date(end).getTime()
  const seats = Number(capacity)
  const changed = title.trim() !== item.title || startsAt !== item.startsAt || endsAt !== item.endsAt || seats !== item.capacity
  const timeIssue = !Number.isSafeInteger(startsAt) || startsAt < 0 ? { field: 'start', message: 'Choose a valid start date and time.' }
    : !Number.isSafeInteger(endsAt) || endsAt <= startsAt ? { field: 'end', message: 'End must be after the start.' }
    : !draft && (startsAt !== item.startsAt || endsAt !== item.endsAt) && startsAt <= Date.now() ? { field: 'start', message: 'Choose a start time in the future.' }
    : null
  const valid = title.trim().length > 0 && !timeIssue && capacity !== '' && Number.isSafeInteger(seats) && seats >= 0 && seats <= 100000
  const save = () => {
    if (!editable || !changed || !valid || locked) return
    const next = { title: title.trim(), startsAt, endsAt, capacity: seats }
    void send({ ...scope, ...next, operation: 'updateOccurrence', occurrenceId: item.id,
      expectedTitle: item.title, expectedStartsAt: item.startsAt, expectedEndsAt: item.endsAt, expectedCapacity: item.capacity },
    () => onSaved({ ...item, ...next }))
  }
  return <AnchoredDialog anchor={anchor} title={editable ? 'Edit shift' : 'Shift details'} busy={busy} onDismiss={onDismiss}
    className="schedule-editor-popover" contentClassName="schedule-editor-content">
    {dismiss => <>
      <p className="schedule-editor-context">{location}{draft && ' · Draft'}</p>
      <form onSubmit={event => { event.preventDefault(); save() }}>
        <Field label="Shift title" value={title} onChange={event => setTitle(event.target.value)} maxLength={200}
          readOnly={!editable} disabled={locked} data-dialog-initial-focus={editable || undefined} />
        <Field label="Starts" type="datetime-local" value={start} onChange={event => setStart(event.target.value)} readOnly={!movable} disabled={locked}
          aria-invalid={timeIssue?.field === 'start' || undefined} aria-describedby={timeIssue?.field === 'start' ? messageId : undefined} />
        <Field label="Ends" type="datetime-local" value={end} onChange={event => setEnd(event.target.value)} readOnly={!movable} disabled={locked}
          aria-invalid={timeIssue?.field === 'end' || undefined} aria-describedby={timeIssue?.field === 'end' ? messageId : undefined} />
        {timeIssue && <p id={messageId} role="status" className="schedule-editor-error">{timeIssue.message}</p>}
        {draft && editable ? <Field label="Volunteer capacity" type="number" min="0" max="100000"
          value={capacity} onChange={event => setCapacity(event.target.value)} disabled={locked} />
          : <p className="schedule-editor-context">{item.capacity} places · {item.assigned} assigned{item.held > 0 && ` · ${item.held} held`}</p>}
        {editable && !movable && !draft && <p className="schedule-editor-context">Dates and times are locked once a shift starts or volunteers commit.</p>}
        <WorkspaceCommandError error={error} retry={retry} />
        <div className="schedule-editor-actions">
          {draft ? editable && <Button type="button" variant="quiet" size="compact" disabled={locked} onClick={onDraft}>Roles</Button>
            : <Button type="button" variant="quiet" size="compact" disabled={locked} onClick={onRoster}>Roster</Button>}
          <span />
          <Button type="button" variant="secondary" size="compact" disabled={busy} onClick={dismiss}>{editable ? 'Cancel' : 'Close'}</Button>
          {editable && <Button className="schedule-editor-save" type="submit" size="compact" state={busy ? 'loading' : 'default'}
            aria-label={busy ? 'Saving shift' : undefined} disabled={locked || !changed || !valid}>Save changes</Button>}
        </div>
      </form>
    </>}
  </AnchoredDialog>
}
