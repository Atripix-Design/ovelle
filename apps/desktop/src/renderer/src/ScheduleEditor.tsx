import { useEffect, useState } from 'react'
import { Button, DateTimePicker, Field, LoadingBoundary, RecordDialog, RecordRow } from '@ovelle/ui'
import pantryImage from './assets/pantry.jpg'
import type { EventDraft, Scope, Shift } from './WorkspaceRecords'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

import { localDateTime, localDateTimeMs } from './schedule-dates'

type Props = {
  request: (value: unknown) => Promise<unknown>; scope: Scope; draft: Shift | null
  onboardingEvent?: EventDraft | null; refresh: () => void; onSaved: (shift: Shift) => void
  onPublished: () => void; onClose: () => void; locationName: string
}
type Details = {
  occurrence?: Shift & { eventBanner: string | null; eventAddress: string | null }
  roles: { id: string; name: string; capacity: number }[]
  criteria: { id: string; roleId: string; name: string }[]
  truncated: boolean; criteriaTruncated: boolean
}

/** A draft can be edited until publication. The server rechecks its prior fields. */
export default function ScheduleEditor({ request, scope, draft, onboardingEvent, refresh, onSaved, onPublished, onClose, locationName }: Props) {
  const [title, setTitle] = useState(draft?.title ?? onboardingEvent?.title ?? '')
  const [start, setStart] = useState(localDateTime(draft?.startsAt))
  const [end, setEnd] = useState(localDateTime(draft?.endsAt))
  const [capacity, setCapacity] = useState(String(draft?.capacity ?? 1))
  const [repeatCount, setRepeatCount] = useState('1')
  const [role, setRole] = useState(''), [roleCapacity, setRoleCapacity] = useState('1')
  const [criterionRole, setCriterionRole] = useState(''), [criterionName, setCriterionName] = useState('')
  const [confirmPublish, setConfirmPublish] = useState(false)
  const [details, setDetails] = useState<Details | null>(null)
  const [revision, setRevision] = useState(0)
  const [readError, setReadError] = useState(false)
  const { busy, error, retry, send } = useWorkspaceCommand(request)
  useEffect(() => {
    if (!draft) return
    let active = true
    request({ operation: 'occurrence', ...scope, occurrenceId: draft.id })
      .then(result => { if (active) { setDetails(result as Details); setReadError(false) } })
      .catch(() => { if (active) setReadError(true) })
    return () => { active = false }
  }, [draft?.id, scope.organizationId, scope.programId, scope.locationId, request, revision])
  const startsAt = draft && start === localDateTime(draft.startsAt) ? draft.startsAt : localDateTimeMs(start)
  const endsAt = draft && end === localDateTime(draft.endsAt) ? draft.endsAt : localDateTimeMs(end)
  const seats = Number(capacity), roleSeats = Number(roleCapacity), count = Number(repeatCount)
  const canRepeat = !draft && !onboardingEvent
  const valid = title.trim().length > 0 && Number.isSafeInteger(startsAt) && startsAt >= 0 &&
    Number.isSafeInteger(endsAt) && endsAt > startsAt && Number.isSafeInteger(seats) && seats > 0 && seats <= 100000 &&
    (!canRepeat || (Number.isInteger(count) && count >= 1 && count <= 12 && (count === 1 || startsAt > Date.now())))
  const dirty = Boolean(draft && (title.trim() !== draft.title || startsAt !== draft.startsAt || endsAt !== draft.endsAt || seats !== draft.capacity))
  const base = { ...scope, title: title.trim(), startsAt, endsAt, capacity: seats }
  const save = () => {
    const input = draft ? { ...base, operation: 'updateOccurrence', occurrenceId: draft.id,
      expectedTitle: draft.title, expectedStartsAt: draft.startsAt, expectedEndsAt: draft.endsAt, expectedCapacity: draft.capacity }
      : canRepeat && count > 1 ? { ...base, operation: 'createShiftSeries', count }
      : { ...base, operation: 'createOccurrence', ...(onboardingEvent && { onboardingEventId: onboardingEvent.id }) }
    void send<{ id: string; seriesId?: string }>(input, result => {
      onSaved({ ...base, id: result.id, seriesId: result.seriesId ?? draft?.seriesId, status: 'draft', held: 0, assigned: 0 })
      refresh()
    })
  }
  const addRole = () => {
    if (!draft) return
    void send({ operation: 'createRole', ...scope, occurrenceId: draft.id, name: role.trim(), capacity: roleSeats }, () => {
      setRole(''); setRevision(value => value + 1)
    })
  }
  const addRequirement = () => {
    if (!draft) return
    void send({ operation: 'createCriterion', ...scope, occurrenceId: draft.id, roleId: criterionRole, name: criterionName.trim() }, () => {
      setCriterionName(''); setRevision(value => value + 1)
    })
  }
  const publish = () => {
    if (!draft) return
    void send({ operation: 'publishOccurrence', ...scope, occurrenceId: draft.id }, () => { onPublished(); refresh() })
  }
  const draftReady = Boolean(details && !details.truncated && !details.criteriaTruncated && details.roles.length)
  const cover = details?.occurrence?.eventBanner || onboardingEvent?.banner || pantryImage
  const locked = busy || Boolean(retry)
  return <RecordDialog title={draft ? 'Edit shift draft' : 'New shift'} busy={busy} onClose={onClose} className="workspace-shift-dialog" footer={<>
    <Button variant="secondary" disabled={locked} onClick={onClose}>Close editor</Button>
    {(!draft || dirty) && <Button disabled={locked || !valid} onClick={save}>
      {draft ? 'Save changes' : canRepeat && count > 1 ? 'Create weekly drafts' : 'Create draft'}
    </Button>}
    {draft && !dirty && !confirmPublish && <Button disabled={locked || !draftReady} onClick={() => setConfirmPublish(true)}>Review publication</Button>}
    {confirmPublish && <Button disabled={locked || dirty || !draftReady} onClick={publish}>Confirm publication</Button>}
  </>}>
    <div className="workspace-constructor">
      <div className="workspace-form">
        <Field label="Title" maxLength={200} value={title} onChange={e => { setTitle(e.target.value); setConfirmPublish(false) }} disabled={locked} />
        <div className="workspace-field-pair">
          <DateTimePicker label="Start" value={start} onValueChange={value => { setStart(value); setConfirmPublish(false) }} disabled={locked} />
          <DateTimePicker label="End" value={end} onValueChange={value => { setEnd(value); setConfirmPublish(false) }} disabled={locked} />
        </div>
        <div className="workspace-field-pair">
          <Field label="Capacity" type="number" min="1" max="100000" value={capacity} onChange={e => { setCapacity(e.target.value); setConfirmPublish(false) }} disabled={locked} />
          <Field label="Location" value={locationName} readOnly />
        </div>
        {canRepeat && <Field label="Weekly occurrences" type="number" min={1} max={12} value={repeatCount}
          hint="Includes the first shift. Weekly drafts keep the organization’s local time."
          onChange={event => setRepeatCount(event.target.value)} disabled={locked} />}
      </div>
      <aside className="workspace-shift-preview" aria-label="Shift preview">
        <img src={cover} alt="" />
        <h3>{title.trim() || 'Shift title'}</h3>
        {Number.isFinite(startsAt) && <p>{new Date(startsAt).toLocaleString()}{Number.isFinite(endsAt) && ` – ${new Date(endsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}</p>}
        <p>{locationName}</p><p>{seats > 0 ? `${seats} places` : 'Capacity to be set'}</p>
      </aside>
    </div>
    {draft && <section className="workspace-form workspace-draft-roles">
      <h3>Roles and requirements</h3>
      {readError ? <p role="alert">Could not load draft roles and requirements.</p> :
        <LoadingBoundary loading={!details} label="Loading roles and requirements">
          <ul className="workspace-record-list">{details?.roles.map(item => <li key={item.id}>
            <RecordRow title={item.name} subtitle={details.criteria.filter(c => c.roleId === item.id).map(c => c.name).join(', ')} details={`${item.capacity} places`} />
          </li>)}</ul>
          {details && !details.roles.length && <p>No roles yet.</p>}
        </LoadingBoundary>}
      <div className="workspace-inline-fields">
        <Field label="Role name" value={role} maxLength={200} onChange={e => setRole(e.target.value)} disabled={locked || dirty} />
        <Field label="Role capacity" type="number" min="1" max="100000" value={roleCapacity} onChange={e => setRoleCapacity(e.target.value)} disabled={locked || dirty} />
        <Button variant="secondary" disabled={locked || dirty || !role.trim() || !Number.isSafeInteger(roleSeats) || roleSeats < 1 || roleSeats > seats} onClick={addRole}>Add role</Button>
      </div>
      {Boolean(details?.roles.length) && <div className="workspace-inline-fields">
        <label>Role for requirement<select value={criterionRole} onChange={e => setCriterionRole(e.target.value)} disabled={locked || dirty}><option value="">Choose role</option>{details?.roles.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <Field label="Requirement name" value={criterionName} maxLength={200} onChange={e => setCriterionName(e.target.value)} disabled={locked || dirty} />
        <Button variant="secondary" disabled={locked || dirty || !criterionRole || !criterionName.trim()} onClick={addRequirement}>Add requirement</Button>
      </div>}
      {(details?.truncated || details?.criteriaTruncated) && <p>Some records continue beyond this page. Publication is unavailable in this view.</p>}
      {confirmPublish && <p role="status">Publish this shift with its current roles and requirements?</p>}
    </section>}
    <WorkspaceCommandError error={error} retry={retry} />
  </RecordDialog>
}
