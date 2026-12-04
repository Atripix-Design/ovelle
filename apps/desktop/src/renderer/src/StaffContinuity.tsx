import { useEffect, useState } from 'react'
import { Button, LoadingBoundary, RecordDialog, RecordRow, Select } from '@ovelle/ui'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

type Event = {
  id: string
  active: number
  sourceName: string | null
  recipientName: string | null
  expiresAt: number | null
  actorName: string | null
}
type Work = {
  kind: 'shift' | 'hours' | 'onboarding' | 'correction' | 'group-contact' | 'intake'
  workId: string
  title: string
  volunteerName: string | null
  program: string
  location: string
  activityAt: number
  canManage: boolean
  event: Event | null
  recipients: {id: string; name: string}[]
}
type Page = {items: Work[]; nextCursor: string | null}

const when = (value: number) => new Date(value).toLocaleString()
const workLabels: Record<Work['kind'], string> = {
  shift: 'Shift coverage',
  hours: 'Hours review',
  onboarding: 'Onboarding review',
  correction: 'Attendance correction',
  'group-contact': 'Group contact',
  intake: 'Recruitment intake',
}
const label = (item: Work) => item.volunteerName ? `${workLabels[item.kind]} for ${item.volunteerName}` : workLabels[item.kind]
const context = (item: Work) => `${label(item)} · ${item.program} · ${item.location} · ${when(item.activityAt)}`
function responsibility(event: Event | null) {
  if (event?.active && event.expiresAt) return `${event.recipientName} until ${when(event.expiresAt)}`
  if (event?.recipientName) return `Needs coverage · last assigned to ${event.recipientName}`
  return 'Unassigned'
}

function EditCoverage({organizationId, item, request, onClose, onSaved}: {
  organizationId: string; item: Work; request: (input: unknown) => Promise<unknown>; onClose: () => void; onSaved: () => void
}) {
  const [recipient, setRecipient] = useState('')
  const [days, setDays] = useState('7')
  const {send, busy, error, retry} = useWorkspaceCommand(request)
  const locked = busy || Boolean(retry)
  function save(recipientId: string | null) {
    void send({operation:'changeStaffContinuity', organizationId, kind:item.kind, workId:item.workId,
      expectedEventId:item.event?.id ?? null, recipientId, durationDays:recipientId ? Number(days) : null}, onSaved)
  }
  return <RecordDialog title="Assign coverage" description={context(item)} busy={busy}
    onClose={() => { if (!locked) onClose() }}
    footer={<>
      <Button variant="secondary" disabled={locked} onClick={onClose}>Cancel</Button>
      {item.event?.recipientName && <Button variant="secondary" disabled={locked} onClick={() => save(null)}>Clear coverage</Button>}
      <Button disabled={locked || !recipient} onClick={() => save(recipient)}>Assign coverage</Button>
    </>}>
    <div className="workspace-form">
      <p>{responsibility(item.event)}</p>
      {item.event?.sourceName && <p>Previous responsibility held by {item.event.sourceName}.</p>}
      {item.event?.actorName && <p>Last change recorded by {item.event.actorName}.</p>}
      <Select label="Replacement" value={recipient} onValueChange={setRecipient} disabled={locked}
        options={[{value:'', label:'Choose eligible staff'}, ...item.recipients.map(member => ({value:member.id, label:member.name}))]}/>
      {item.recipients.length === 0 && <p>No eligible staff for this work.</p>}
      <Select label="Coverage duration" value={days} onValueChange={setDays} disabled={locked}
        options={[{value:'1', label:'1 day'}, {value:'7', label:'7 days'}, {value:'30', label:'30 days'}]}/>
      <p>Coverage ends when the work closes or the selected duration expires.</p>
      <WorkspaceCommandError error={error} retry={retry}/>
    </div>
  </RecordDialog>
}

export function StaffContinuity({organizationId, staffRevision, request}: {
  organizationId: string; staffRevision: number; request: (input: unknown) => Promise<unknown>
}) {
  const [cursor, setCursor] = useState<string>()
  const [page, setPage] = useState<Page|null>(null)
  const [selected, setSelected] = useState<Work|null>(null)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState(false)
  function refresh() { setCursor(undefined); setRevision(value => value + 1) }

  useEffect(() => {
    let live = true
    setPage(null)
    setError(false)
    void request({operation:'staffContinuity', organizationId, ...(cursor ? {cursor} : {})}).then(result => {
      if (live) setPage(result as Page)
    }).catch(() => { if (live) setError(true) })
    return () => { live = false }
  }, [cursor, organizationId, request, revision, staffRevision])

  return <section className="workspace-panel" aria-label="Staff coverage">
    <div className="workspace-panel-head"><h2>Staff coverage</h2>
      <Button variant="secondary" size="compact" onClick={refresh}>Refresh coverage</Button>
    </div>
    {error && <p role="alert">Staff coverage could not be loaded.</p>}
    <LoadingBoundary loading={!page && !error} label="Loading staff coverage">
      {page?.items.length === 0 && <p>No open coverage in your scope.</p>}
      {page && <ul className="workspace-record-list">
        {page.items.map(item => <li key={`${item.kind}:${item.workId}`}>
          <RecordRow title={item.title} subtitle={`${context(item)} · ${responsibility(item.event)}`}
            actions={item.canManage ? <Button variant="secondary" size="compact" onClick={() => setSelected(item)}>Manage coverage</Button> : undefined}/>
        </li>)}
      </ul>}
    </LoadingBoundary>
    {cursor && <Button variant="quiet" size="compact" onClick={() => setCursor(undefined)}>First page</Button>}
    {page?.nextCursor && <Button variant="quiet" size="compact" onClick={() => setCursor(page.nextCursor!)}>Next page</Button>}
    {selected && <EditCoverage organizationId={organizationId} item={selected} request={request}
      onClose={() => setSelected(null)} onSaved={() => { setSelected(null); refresh() }}/>}
  </section>
}
