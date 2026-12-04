import { useEffect, useState, type FormEvent } from 'react'
import { Button, LoadingBoundary, RecordDialog, RecordRow, Select } from '@ovelle/ui'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

type Member = { id: string; displayName: string; preset: 'admin' | 'coordinator'; state: 'active' | 'revoked' }
type Access = { manage: boolean; review: boolean; reviewer: { membershipId: string | null; version: number } | null }
type Decision = 'agreed' | 'alternative' | 'declined'
type Adjustment = {
  id: string
  volunteerName: string
  requestedAdjustment: string
  version: number
  decision: Decision | null
  plan: string | null
}
type Volunteer = { id: string; name: string }
type Props = { organizationId: string; request: (input: unknown) => Promise<unknown>; members: Member[] }

const decisions = { agreed: 'Agreed', alternative: 'Alternative offered', declined: 'Declined' }
const decisionOptions = Object.entries(decisions).map(([value, label]) => ({ value, label }))
const privateText = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const

export function VolunteerAccommodations({ organizationId, request, members }: Props) {
  const [access, setAccess] = useState<Access | null>(null)
  const [reviewerId, setReviewerId] = useState<string | null>(null)
  const [queue, setQueue] = useState<Adjustment[] | null>(null)
  const [volunteers, setVolunteers] = useState<Volunteer[]>([])
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState<Adjustment | null>(null)
  const [assisting, setAssisting] = useState(false)
  const [volunteer, setVolunteer] = useState('')
  const [adjustment, setAdjustment] = useState('')
  const [decision, setDecision] = useState<Decision | ''>('')
  const [plan, setPlan] = useState('')
  const { send, busy, error, retry } = useWorkspaceCommand(request)
  const locked = busy || !!retry

  useEffect(() => {
    let live = true
    void request({ operation: 'accommodationAccess', organizationId }).then(async value => {
      if (!live) return
      const next = value as Access
      setAccess(next)
      setReviewerId(next.reviewer?.membershipId ?? null)
      if (!next.review) return
      const [cases, people] = await Promise.all([
        request({ operation: 'accommodationQueue', organizationId }) as Promise<{ requests: Adjustment[] }>,
        request({ operation: 'accommodationVolunteers', organizationId }) as Promise<{ volunteers: Volunteer[] }>,
      ])
      if (live) { setQueue(cases.requests); setVolunteers(people.volunteers) }
    }).catch(() => { if (live) setAccess(null) })
    return () => { live = false }
  }, [organizationId, request, revision])

  function refresh() {
    setSelected(null)
    setAssisting(false)
    setQueue(null)
    setVolunteers([])
    setRevision(current => current + 1)
  }

  function open(item: Adjustment) {
    setSelected(item)
    setDecision(item.decision ?? '')
    setPlan(item.plan ?? '')
  }

  function submitAssisted(event: FormEvent) {
    event.preventDefault()
    if (!volunteer || !adjustment.trim() || locked) return
    void send({ operation: 'requestAccommodation', organizationId, volunteerAccountId: volunteer, adjustment }, refresh)
  }

  function submitPlan(event: FormEvent) {
    event.preventDefault()
    if (!selected || !decision || !plan.trim() || locked) return
    void send({ operation: 'respondToAccommodation', organizationId, accommodationId: selected.id,
      expectedVersion: selected.version, decision, plan }, refresh)
  }

  if (!access || (!access.manage && !access.review)) return null
  const eligible = members.filter(member => member.preset === 'admin' && member.state === 'active')
  const reviewer = access.reviewer
  return <section className="workspace-panel" aria-label="Restricted volunteer adjustments">
    <div className="workspace-panel-head">
      <h2>Volunteer adjustments</h2>
      <Button size="compact" variant="secondary" disabled={locked} onClick={refresh}>Refresh adjustment access</Button>
      {access.review && volunteers.length > 0 && <Button size="compact" disabled={locked} onClick={() => {
        setVolunteer('')
        setAdjustment('')
        setAssisting(true)
      }}>Enter an assisted request</Button>}
    </div>
    {access.manage && reviewer && <div className="workspace-form">
      <p>Choose one administrator with a passkey to review adjustment requests. Verify your passkey before saving.</p>
      <Select label="Assigned adjustment reviewer" value={reviewerId ?? ''} disabled={locked}
        options={[{ value: '', label: 'No designated reviewer' }, ...eligible.map(member => ({ value: member.id, label: member.displayName }))]}
        onValueChange={value => setReviewerId(value || null)}/>
      <Button disabled={locked || reviewerId === reviewer.membershipId} onClick={() => void send({
        operation: 'setAccommodationReviewer', organizationId, membershipId: reviewerId, expectedVersion: reviewer.version,
      }, refresh)}>Save adjustment reviewer</Button>
    </div>}
    {access.review && <LoadingBoundary loading={queue === null} label="Loading adjustment requests">
      {queue?.length === 0 ? <p>No adjustment requests to review.</p> : <ul className="workspace-record-list">
        {queue?.map(item => <li key={item.id}>
          <RecordRow title={item.volunteerName} subtitle={item.decision ? decisions[item.decision] : 'Awaiting review'}
            actions={<Button size="compact" variant="secondary" disabled={locked} onClick={() => open(item)}>Review adjustment</Button>}/>
        </li>)}
      </ul>}
    </LoadingBoundary>}
    {!selected && !assisting && <WorkspaceCommandError error={error} retry={retry}/>}
    {access.review && assisting && <RecordDialog title="Enter an assisted request" busy={busy} onClose={() => { if (!locked) setAssisting(false) }}>
      <form className="workspace-form" onSubmit={submitAssisted}>
        <Select label="Volunteer" value={volunteer} disabled={locked}
          options={[{ value: '', label: 'Choose a linked volunteer' }, ...volunteers.map(person => ({ value: person.id, label: person.name }))]}
          onValueChange={setVolunteer}/>
        <label>Practical adjustment<textarea rows={3} maxLength={1200} value={adjustment} disabled={locked}
          onChange={event => setAdjustment(event.target.value)}/></label>
        <p>Record what the volunteer asked for. Keep medical details out of the request.</p>
        <WorkspaceCommandError error={error} retry={retry}/>
        <Button type="submit" disabled={locked || !volunteer || !adjustment.trim()}>Save assisted request</Button>
      </form>
    </RecordDialog>}
    {access.review && selected && <RecordDialog title="Review adjustment" busy={busy} onClose={() => { if (!locked) setSelected(null) }}>
      <form className="workspace-form" onSubmit={submitPlan}>
        <h3>{selected.volunteerName}</h3>
        <p style={privateText}>{selected.requestedAdjustment}</p>
        <Select label="Adjustment outcome" value={decision} disabled={locked}
          options={[{ value: '', label: 'Choose an outcome' }, ...decisionOptions]} onValueChange={value => setDecision(value as Decision | '')}/>
        <label>Response to the volunteer<textarea rows={3} maxLength={1200} value={plan} disabled={locked}
          onChange={event => setPlan(event.target.value)}/></label>
        <p>Explain the practical plan or decision. The volunteer can see this response.</p>
        <WorkspaceCommandError error={error} retry={retry}/>
        <Button type="submit" disabled={locked || !decision || !plan.trim()}>Save adjustment outcome</Button>
      </form>
    </RecordDialog>}
  </section>
}
