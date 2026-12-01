import { useEffect, useState } from 'react'
import { Button, LoadingBoundary, RecordDialog, RecordRow, workspaceIcons } from '@ovelle/ui'
import { formatHours, Initials, WorkspaceRecordIcon } from './WorkspaceRecords'
import type { Scope } from './WorkspaceRecords'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

export type Hours = {
  id: string; personId?: string; occurrenceId?: string; name: string; title: string; state: string
  startAt: number; endAt: number; breakMinutes: number; checkedInAt: number | null; checkedOutAt: number | null
}
type HoursView = 'hours' | 'follow-up' | 'recognition'
type Decision = { id: string; decision: string; approvedMinutes: number | null; reason?: string }
type Props = {
  records: Hours[]; loading: boolean; cursor: string | null; onMore: () => void
  selectedId: string; select: (id: string) => void; scope: Scope
  request: (input: unknown) => Promise<unknown>; onChanged: (view: HoursView, id: string) => void
  openPerson: (personId: string) => void; openShift: (occurrenceId: string) => void
  view: HoursView; locationName: string
}

const dateTime = (value: number | null) => value === null ? 'Not recorded' : new Date(value).toLocaleString()
const duration = (record: Hours) => (record.endAt - record.startAt) / 60000 - record.breakMinutes

function HoursDetail({ record, scope, request, onChanged, openPerson, openShift, locationName }: Pick<Props,'scope'|'request'|'onChanged'|'openPerson'|'openShift'|'locationName'> & { record: Hours }) {
  const [history, setHistory] = useState<{ decisions: Decision[]; nextCursor: string | null } | null>(null)
  const [readError, setReadError] = useState('')
  const [dialog, setDialog] = useState<'approve' | 'clarify' | 'answer' | null>(null)
  const [note, setNote] = useState('')
  const { send, busy, error, retry } = useWorkspaceCommand(request)
  useEffect(() => {
    let current = true
    request({ operation: 'hoursHistory', ...scope, submissionId: record.id })
      .then(value => { if (current) setHistory(value as typeof history) })
      .catch(() => { if (current) setReadError('Decision history could not be loaded.') })
    return () => { current = false }
  }, [request, scope.organizationId, scope.programId, scope.locationId, record.id, record.state])
  const latest = history?.decisions.at(-1)
  const complete = Boolean(history && !history.nextCursor)
  const total = duration(record)
  const save = () => {
    if (!dialog || !complete) return
    const base = { ...scope, submissionId: record.id, expectedDecisionId: latest?.id ?? null }
    const input = dialog === 'answer' ? { ...base, operation: 'recordClarification', response: note.trim() }
      : { ...base, operation: 'reviewHours', decision: dialog, approvedMinutes: dialog === 'approve' ? total : null, reason: dialog === 'clarify' ? note.trim() : null }
    void send(input, () => { setDialog(null); setNote(''); onChanged(dialog === 'approve' ? 'recognition' : dialog === 'clarify' ? 'follow-up' : 'hours', record.id) })
  }
  const locked = busy || Boolean(retry)
  return <article className="workspace-panel workspace-hours-detail">
    <div className="workspace-panel-head"><div>
      <h2>{record.personId ? <button className="workspace-link" onClick={() => openPerson(record.personId!)}>{record.name}</button> : record.name}</h2>
      <p>{record.occurrenceId ? <button className="workspace-link" onClick={() => openShift(record.occurrenceId!)}>{record.title}</button> : record.title} · {locationName}</p>
    </div><span className="workspace-state" data-state={record.state}>{record.state === 'clarification' ? 'Awaiting clarification' : record.state}</span></div>
    <dl className="workspace-hours-facts">
      <div><dt>Recorded attendance</dt><dd>{dateTime(record.checkedInAt)} – {dateTime(record.checkedOutAt)}</dd></div>
      <div><dt>Reported interval</dt><dd>{dateTime(record.startAt)} – {dateTime(record.endAt)}</dd></div>
      <div><dt>Unpaid break</dt><dd>{record.breakMinutes} min</dd></div>
      <div><dt>Submitted</dt><dd>{formatHours(total)}</dd></div>
      <div><dt>Approved</dt><dd>{record.state === 'approved' && complete && latest?.approvedMinutes != null ? formatHours(latest.approvedMinutes) : '—'}</dd></div>
      {latest?.reason && <div><dt>Review note</dt><dd>{latest.reason}</dd></div>}
    </dl>
    {readError && <p role="alert">{readError}</p>}
    {history?.nextCursor && <p>Decision history continues beyond this page.</p>}
    <div className="workspace-inspector-actions">
      {record.state === 'pending' && <>
        <Button variant="secondary" disabled={!complete} onClick={() => setDialog('clarify')}>Request clarification</Button>
        <Button disabled={!complete || !Number.isSafeInteger(total) || total < 1} onClick={() => setDialog('approve')}>Approve hours</Button>
      </>}
      {record.state === 'clarification' && <Button disabled={!complete || !latest} onClick={() => setDialog('answer')}>Record response</Button>}
    </div>
    {dialog && <RecordDialog title={dialog === 'approve' ? 'Approve service hours' : dialog === 'clarify' ? 'Request clarification' : 'Record clarification response'}
      description={`${record.name} · ${record.title}`} busy={busy} onClose={() => setDialog(null)} footer={<>
        <Button variant="secondary" disabled={locked} onClick={() => setDialog(null)}>Cancel</Button>
        <Button disabled={locked || (dialog !== 'approve' && !note.trim())} onClick={save}>{dialog === 'approve' ? 'Confirm approval' : dialog === 'clarify' ? 'Save clarification request' : 'Save response'}</Button>
      </>}>
      {dialog === 'approve' ? <p>Approve {formatHours(total)} of submitted service?</p> : <div className="workspace-form">
        <label>{dialog === 'clarify' ? 'Clarification note' : 'Response'}<textarea value={note} maxLength={500} disabled={locked} onChange={event => setNote(event.target.value)} /></label>
        {dialog === 'clarify' && <p>The request is saved for staff to follow up.</p>}
      </div>}
      <WorkspaceCommandError error={error} retry={retry} />
    </RecordDialog>}
  </article>
}

export function WorkspaceHours({ records, loading, cursor, onMore, selectedId, select, view, ...detail }: Props) {
  const { scope, request } = detail
  const [linked, setLinked] = useState<{ key: string; record?: Hours } | null>(null)
  const state = view === 'hours' ? 'pending' : view === 'recognition' ? 'approved' : 'clarification'
  const visible = records.filter(record => record.state === state)
  const inQueue = visible.some(item => item.id === selectedId)
  const key = JSON.stringify([scope.organizationId, scope.programId, scope.locationId, state, selectedId])
  useEffect(() => {
    if (loading || !selectedId || inQueue) return
    let active = true
    request({ operation: 'hoursHistory', ...scope, submissionId: selectedId })
      .then(value => {
        const { submission } = value as { submission: Hours }
        if (active) setLinked({ key, record: submission.state === state ? submission : undefined })
      })
      .catch(() => { if (active) setLinked({ key }) })
    return () => { active = false }
  }, [request, key, loading, selectedId, inQueue, state])
  const waitingForLink = Boolean(selectedId && !inQueue && linked?.key !== key)
  const exact = linked?.key === key ? linked.record : undefined
  const rows = !inQueue && exact ? [exact, ...visible] : visible
  const selected = selectedId ? rows.find(item => item.id === selectedId) : rows[0]
  return <LoadingBoundary loading={loading} label="Loading service hours">
    <div className="workspace-hours">
      <section className="workspace-panel">
        <div className="workspace-panel-head"><h2>{view === 'hours' ? 'Pending review' : view === 'recognition' ? 'Approved submissions' : 'Awaiting clarification'}</h2></div>
        <ul className="workspace-record-list">{rows.map(item => <li key={item.id} data-selected={item.id === selected?.id || undefined}>
          <RecordRow title={item.name} subtitle={item.title} leading={<Initials name={item.name} />} details={formatHours(duration(item))} onOpen={() => select(item.id)} />
        </li>)}</ul>
        {!rows.length && <div className="workspace-hours-empty">
          <WorkspaceRecordIcon icon={workspaceIcons.hours} />
          <h3>{cursor ? 'No matching records on this page' : view === 'follow-up' ? 'Nothing needs clarification' : view === 'recognition' ? 'No approved hours yet' : 'No hours to review'}</h3>
          <p>{cursor ? 'Load more submissions to continue looking.' : view === 'follow-up' ? 'Hours you request more information about will appear here.' : view === 'recognition' ? 'Approved submissions will appear here.' : 'Submitted volunteer hours will appear here for review.'}</p>
        </div>}
        {cursor && <div className="workspace-section-empty"><Button size="compact" variant="secondary" onClick={onMore}>Load more submissions</Button></div>}
      </section>
      {selected ? <HoursDetail key={JSON.stringify([scope.organizationId, scope.programId, scope.locationId, selected.id, selected.state])} record={selected} {...detail} />
        : waitingForLink ? <p role="status">Loading linked submission…</p>
        : selectedId && <p role="status">This submission is unavailable in this view.</p>}
    </div>
  </LoadingBoundary>
}
