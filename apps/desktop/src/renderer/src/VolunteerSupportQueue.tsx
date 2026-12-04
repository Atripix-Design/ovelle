import { useEffect, useState, type FormEvent } from 'react'
import { Button, DateTimePicker, Field, LoadingBoundary, RecordDialog, RecordRow, Select } from '@ovelle/ui'
import type { Scope } from './WorkspaceRecords'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

const states = {
  open: 'Open', in_progress: 'In progress', awaiting_volunteer: 'Awaiting volunteer',
  resolved: 'Resolved', closed: 'Closed',
} as const
const sources = { portal: 'Volunteer portal', phone: 'Phone', in_person: 'In person' } as const
const stateOptions = Object.entries(states).map(([value, label]) => ({ value, label }))
type State = keyof typeof states
type Summary = {
  id: string; concern: string; source: keyof typeof sources; openedAt: number; state: State
  volunteerName: string; overdue: boolean; unassigned: boolean
}
type Detail = Omit<Summary, 'volunteerName' | 'overdue' | 'unassigned'> & {
  version: number; dueAt: number | null; assigneeId: string | null; nextAction: string | null
  assignees: { id: string; name: string }[]
  updates: { version: number; actor: 'volunteer' | 'staff'; actorName: string; state: State; message: string | null; internalNote: string | null; createdAt: number }[]
}
type Props = { scope: Scope; personId?: string; request: (input: unknown) => Promise<unknown> }
const terminal = (state: State) => state === 'closed' || state === 'resolved'
function localValue(value: number) {
  return new Date(value - new Date(value).getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

export function VolunteerSupportQueue({ scope, personId, request }: Props) {
  const [queue, setQueue] = useState<{ requests: Summary[]; canRecord: boolean; truncated: boolean } | null>(null)
  const [selected, select] = useState<string | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [loadingError, setLoadingError] = useState('')
  const [revision, setRevision] = useState(0)
  const [filter, setFilter] = useState('active')
  const [recording, setRecording] = useState(false)
  const [notice, setNotice] = useState('')
  const { organizationId, programId, locationId } = scope

  useEffect(() => {
    let current = true
    void request({
      operation: 'volunteerSupportQueue', organizationId, programId, locationId, ...(personId && { personId }),
    }).then(result => { if (current) setQueue(result as typeof queue) })
      .catch(() => { if (current) { setQueue(null); select(null); setDetail(null) } })
    return () => { current = false }
  }, [request, organizationId, programId, locationId, personId, revision])

  useEffect(() => {
    if (!selected) return
    let current = true
    void request({ operation: 'volunteerSupportDetail', organizationId, programId, locationId, requestId: selected })
      .then(value => { if (current) setDetail(value as Detail) })
      .catch(() => { if (current) setLoadingError('This request could not be loaded. Refresh the follow-up queue and try again.') })
    return () => { current = false }
  }, [selected, request, organizationId, programId, locationId])
  function open(id: string) { setDetail(null); setLoadingError(''); setNotice(''); select(id) }
  function saved(message: string) {
    select(null); setDetail(null); setRecording(false); setNotice(message); setRevision(value => value + 1)
  }
  if (!queue) return null
  const visible = queue.requests.filter(item => filter === 'all' || !terminal(item.state)
    && (filter === 'active' || filter === 'overdue' && item.overdue || filter === 'unassigned' && item.unassigned))
  return <section className="workspace-panel" aria-label="Volunteer support">
    <div className="workspace-panel-head"><h2>Volunteer support</h2>
      <Button size="compact" variant="secondary" onClick={() => setRevision(value => value + 1)}>Refresh support queue</Button>
      {queue.canRecord && <Button size="compact" onClick={() => { setRecording(true); setNotice('') }}>Record support request</Button>}
    </div>
    <Select label="Support requests" value={filter} onValueChange={setFilter}
      options={[{ value: 'active', label: 'Active' }, { value: 'overdue', label: 'Overdue' },
        { value: 'unassigned', label: 'Unassigned' }, { value: 'all', label: 'All requests' }]} />
    {visible.length ? <ul className="workspace-record-list">{visible.map(item => <li key={item.id}>
      <RecordRow title={personId ? item.concern : item.volunteerName}
        subtitle={personId ? sources[item.source] : item.concern}
        details={[states[item.state], item.overdue && 'Overdue', item.unassigned && !terminal(item.state) && 'Unassigned'].filter(Boolean).join(' · ')}
        actions={<Button size="compact" variant="secondary" onClick={() => open(item.id)}>Review support request</Button>} />
    </li>)}</ul> : <p className="workspace-section-empty">No support requests match this view.</p>}
    {queue.truncated && <p>Showing the first 50 requests in this scope.</p>}
    {notice && <p role="status">{notice}</p>}
    {recording && personId && <RecordSupport scope={scope} personId={personId} request={request}
      onClose={() => setRecording(false)} onSaved={() => saved('Support request recorded.')} />}
    {selected && (detail
      ? <EditSupport key={detail.id + ':' + detail.version} detail={detail} scope={scope} request={request}
        onClose={() => select(null)} onSaved={() => saved('Support request updated.')} />
      : <RecordDialog title="Review support request" onClose={() => select(null)}>
        {loadingError ? <p role="alert">{loadingError}</p> : <p role="status">Loading support request…</p>}
      </RecordDialog>)}
  </section>
}

function RecordSupport({ scope, personId, request, onClose, onSaved }: Props & { onClose: () => void; onSaved: () => void }) {
  const [source, setSource] = useState('phone')
  const [concern, setConcern] = useState('')
  const { send, busy, error, retry } = useWorkspaceCommand(request)
  const locked = busy || Boolean(retry)
  return <RecordDialog title="Record support request" busy={busy} onClose={() => { if (!locked) onClose() }}>
    <form className="workspace-form" onSubmit={event => {
      event.preventDefault()
      if (!locked && concern.trim()) void send({ operation: 'recordVolunteerSupport', ...scope, personId, source, concern }, onSaved)
    }}>
      <Select label="How the volunteer asked" value={source} onValueChange={setSource} disabled={locked}
        options={[{ value: 'phone', label: sources.phone }, { value: 'in_person', label: sources.in_person }]} />
      <Field label="Volunteer’s request" hint="The volunteer can read this entry." value={concern} disabled={locked}
        required maxLength={600} onChange={event => setConcern(event.target.value)} />
      <WorkspaceCommandError error={error} retry={retry} />
      <Button type="submit" disabled={locked}>Record request</Button>
    </form>
  </RecordDialog>
}

function EditSupport({ detail, scope, request, onClose, onSaved }: Props & {
  detail: Detail; onClose: () => void; onSaved: () => void
}) {
  const [state, setState] = useState(detail.state)
  const [assigneeId, setAssignee] = useState(detail.assigneeId ?? '')
  const originalDue = detail.dueAt === null ? '' : localValue(detail.dueAt)
  const [due, setDue] = useState(originalDue)
  const [nextAction, setNextAction] = useState(detail.nextAction ?? '')
  const [message, setMessage] = useState('')
  const [internalNote, setInternalNote] = useState('')
  const [validation, setValidation] = useState('')
  const { send, busy, error, retry } = useWorkspaceCommand(request)
  const locked = busy || Boolean(retry)
  const requireMessage = detail.state !== state && (terminal(detail.state) || terminal(state))
  const assignees = [
    { value: '', label: 'Unassigned' },
    ...detail.assignees.map(item => ({ value: item.id, label: item.name })),
  ]
  if (detail.assigneeId && !detail.assignees.some(item => item.id === detail.assigneeId)) {
    assignees.push({ value: detail.assigneeId, label: 'Previous assignee' })
  }
  function save(event: FormEvent) {
    event.preventDefault()
    if (locked) return
    const dueAt = due === originalDue ? detail.dueAt : due ? new Date(due).getTime() : null
    if (dueAt !== null && (!Number.isFinite(dueAt) || localValue(dueAt) !== due)) {
      setValidation('Enter a complete due date and time, or clear it.')
      return
    }
    setValidation('')
    void send({
      operation: 'updateVolunteerSupport', ...scope, requestId: detail.id, expectedVersion: detail.version,
      state, assigneeId: assigneeId || null, dueAt, nextAction: nextAction.trim() || null,
      message: message.trim() || null, internalNote: internalNote.trim() || null,
    }, onSaved)
  }
  return <RecordDialog title="Review support request" busy={busy} onClose={() => { if (!locked) onClose() }}>
    <form className="workspace-form" onSubmit={save}>
      <p>{sources[detail.source]} · {new Date(detail.openedAt).toLocaleString()}</p>
      <p>{detail.concern}</p>
      {detail.updates.length > 0 && <ol>{detail.updates.map(item => <li key={item.version}>
        <p>{item.actorName} · {states[item.state]} · {new Date(item.createdAt).toLocaleString()}</p>
        {item.message && <p>{item.message}</p>}
        {item.internalNote && <p><strong>Private staff note</strong> {item.internalNote}</p>}
      </li>)}</ol>}
      <Select label="Request status" value={state} onValueChange={value => setState(value as State)}
        options={stateOptions} disabled={locked} />
      <Select label="Assigned coordinator" value={assigneeId} onValueChange={setAssignee} options={assignees} disabled={locked} />
      <DateTimePicker label="Follow-up due" value={due} onValueChange={setDue} disabled={locked} />
      {due && <Button type="button" variant="quiet" disabled={locked} onClick={() => setDue('')}>Clear due date</Button>}
      <Field label="Staff next action" value={nextAction} onChange={event => setNextAction(event.target.value)} maxLength={240} disabled={locked} />
      <Field label="Update for the volunteer" value={message} onChange={event => setMessage(event.target.value)}
        maxLength={600} disabled={locked} required={requireMessage} />
      <Field label="Private staff note" value={internalNote} onChange={event => setInternalNote(event.target.value)}
        maxLength={600} disabled={locked} />
      {validation && <p role="alert">{validation}</p>}
      <WorkspaceCommandError error={error} retry={retry} />
      <Button type="submit" disabled={locked}>Save support update</Button>
    </form>
  </RecordDialog>
}
