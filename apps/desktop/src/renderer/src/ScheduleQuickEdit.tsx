import { useEffect, useState } from 'react'
import { AnchoredDialog, Button, Field } from '@ovelle/ui'
import { localDateTime } from './schedule-dates'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'
import type { Scope, Shift } from './WorkspaceRecords'

export function ScheduleQuickEdit({ item, anchor, location, scope, request, onSaved, onDismiss, onRoster, onDraft, onBusyChange }: {
  item: Shift; anchor: HTMLElement; location: string; scope: Scope; request: (input: unknown) => Promise<unknown>
  onSaved: (item: Shift) => void; onDismiss: () => void; onRoster: () => void; onDraft: () => void; onBusyChange: (busy: boolean) => void
}) {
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
  const validTime = Number.isSafeInteger(startsAt) && Number.isSafeInteger(endsAt) && endsAt > startsAt && startsAt >= 0 &&
    (draft || (startsAt === item.startsAt && endsAt === item.endsAt) || startsAt > Date.now())
  const valid = title.trim().length > 0 && validTime && capacity !== '' && Number.isSafeInteger(seats) && seats >= 0 && seats <= 100000
  const save = () => {
    if (!editable || !changed || !valid || locked) return
    const next = { title: title.trim(), startsAt, endsAt, capacity: seats }
    void send({ ...scope, ...next, operation: 'updateOccurrence', occurrenceId: item.id,
      expectedTitle: item.title, expectedStartsAt: item.startsAt, expectedEndsAt: item.endsAt, expectedCapacity: item.capacity },
    () => onSaved({ ...item, ...next }))
  }
  return <AnchoredDialog anchor={anchor} title={editable ? 'Edit shift' : 'Shift details'} busy={busy} onDismiss={onDismiss}
    className="schedule-editor-popover" contentClassName="schedule-editor-content">
    <p className="schedule-editor-context">{location}{draft && ' · Draft'}</p>
    <form onSubmit={event => { event.preventDefault(); save() }}>
      <Field label="Shift title" value={title} onChange={event => setTitle(event.target.value)} maxLength={200}
        readOnly={!editable} disabled={locked} data-dialog-initial-focus={editable || undefined} />
      <Field label="Starts" type="datetime-local" value={start} onChange={event => setStart(event.target.value)} readOnly={!movable} disabled={locked} />
      <Field label="Ends" type="datetime-local" value={end} onChange={event => setEnd(event.target.value)} readOnly={!movable} disabled={locked} />
      {draft && editable ? <Field label="Volunteer capacity" type="number" min="0" max="100000"
        value={capacity} onChange={event => setCapacity(event.target.value)} disabled={locked} />
        : <p className="schedule-editor-context">{item.capacity} places · {item.assigned} assigned{item.held > 0 && ` · ${item.held} held`}</p>}
      {editable && !movable && !draft && <p className="schedule-editor-context">Dates and times are locked once a shift starts or volunteers commit.</p>}
      {!validTime && <p role="status" className="schedule-editor-context">Choose a valid start and a later end time.</p>}
      <WorkspaceCommandError error={error} retry={retry} />
      <div className="schedule-editor-actions">
        {draft ? editable && <Button type="button" variant="quiet" size="compact" disabled={locked} onClick={onDraft}>Roles</Button>
          : <Button type="button" variant="quiet" size="compact" disabled={locked} onClick={onRoster}>Roster</Button>}
        <span />
        <Button type="button" variant="secondary" size="compact" disabled={busy} onClick={onDismiss}>{editable ? 'Cancel' : 'Close'}</Button>
        {editable && <Button type="submit" size="compact" disabled={locked || !changed || !valid}>{busy ? 'Saving…' : 'Save changes'}</Button>}
      </div>
    </form>
  </AnchoredDialog>
}
