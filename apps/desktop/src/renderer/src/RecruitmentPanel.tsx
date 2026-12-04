import { useState } from 'react'
import { Button, Field, LoadingBoundary, RecordDialog, Select } from '@ovelle/ui'
import type { IntakeField, IntakeForm, ReviewedIntake } from '../../../../shared/recruitment-intake'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'
import RecruitmentIntakeEditor from './RecruitmentIntakeEditor'

type Outcome = 'next_step' | 'declined'
type Applicant = {id:string; name:string; email:string; status:'pending'|'confirmed'|Outcome; canDecide:boolean;
  intake?:ReviewedIntake; decision?:{id:string; outcome:Outcome; message:string; contributor:string; decidedAt:number}}
const statusLabels = {pending:'Awaiting review', confirmed:'Confirmed', next_step:'Next step recorded', declined:'Application declined'} as const
const outcomeOptions = [{value:'next_step', label:'Give a next step'}, {value:'declined',label:'Decline application'}]

type Review = {
  listed: boolean
  canManage: boolean
  form?: IntakeForm
  applicants: Applicant[]
}

/** Publication and the staff-reviewed application queue share the shift scope. */
export default function RecruitmentPanel({ scope, occurrenceId, request }: {
  scope: { organizationId: string; programId: string; locationId: string }
  occurrenceId: string
  request: (input: unknown) => Promise<unknown>
}) {
  const [opened, setOpened] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [editing, setEditing] = useState(false)
  const [applicant, setApplicant] = useState<Applicant|null>(null)
  const [view, setView] = useState<Review|null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = { ...scope, occurrenceId }
  function overview() { return request({ operation: 'recruitmentOverview', ...input, idempotencyKey: crypto.randomUUID() }) as Promise<Review> }
  async function load(listed?: boolean) {
    setOpened(true); setBusy(true); setError('')
    try {
      if (listed !== undefined) {
        await request({ operation: 'setRecruitmentListing', ...input, listed, idempotencyKey: crypto.randomUUID() })
        setConfirm(false)
      }
      setView(await overview()); setEditing(false)
    } catch { setError('Recruitment could not load or save. Check your access and the current shift status.') }
    finally { setBusy(false) }
  }
  async function save(version: number, fields: IntakeField[]) {
    setBusy(true); setError('')
    try {
      const form = await request({ operation: 'saveRecruitmentForm', ...input, version, fields,
        idempotencyKey: crypto.randomUUID() }) as IntakeForm
      setView(current => current && { ...current, form })
      setEditing(false)
    } catch {
      setError('Questions could not be saved. Another coordinator may have updated them. Refresh applications to open the current form.')
    } finally { setBusy(false) }
  }
  return <section className="workflow-card" aria-label="Volunteer recruitment">
    {!opened ? <Button variant="secondary" onClick={() => void load()}>Recruit volunteers</Button> : <>
      <h3>Volunteer recruitment</h3>
      {error && <p role="alert">{error}</p>}
      <LoadingBoundary loading={busy} label="Updating recruitment">
        <p>{view?.listed ? 'This shift is open to public applications.' : 'Public applications are closed.'}</p>
        {view?.canManage && <>{!view.listed && confirm && <p>Publish the shift title, organization and schedule on Ovelle’s public opportunities page. Applications require coordinator review.</p>}
          <Button disabled={busy} onClick={() => view.listed || confirm ? void load(!view.listed) : setConfirm(true)}>
            {view.listed ? 'Close public applications' : confirm ? 'Publish opportunity' : 'Open public applications'}
          </Button></>}
        {view?.form && (editing
          ? <RecruitmentIntakeEditor form={view.form} busy={busy} save={(version, fields) => void save(version, fields)} cancel={() => setEditing(false)}/>
          : <Button variant="secondary" disabled={busy} onClick={() => setEditing(true)}>Edit application questions</Button>)}
        {!!view?.applicants.length && <>
          <h4>Applications</h4>
          <p>Use Add volunteer to match or create the applicant's record. Review their readiness and send a private signup link to the email below.</p>
          <ul>{view.applicants.map(person => <li key={person.id}>
            <strong>{person.name}</strong> · {person.email} · {statusLabels[person.status]}
            {!!person.intake?.responses.length && <dl aria-label={`Application answers from ${person.name}`}>
              {person.intake.responses.map(({ label, answer }) => <div key={label}>
                <dt>{label}</dt><dd>{typeof answer === 'boolean' ? (answer ? 'Yes' : 'No') : answer ?? 'Skipped'}</dd>
              </div>)}
            </dl>}
            {person.decision && <p>Updated by {person.decision.contributor}. {person.decision.message}</p>}
            {person.canDecide && <Button variant="secondary" size="compact" onClick={() => setApplicant(person)}>
              {person.decision ? 'Update application decision' : 'Review application'}
            </Button>}
          </li>)}</ul>
        </>}
      </LoadingBoundary>
      <Button variant="secondary" disabled={busy} onClick={() => void load()}>Refresh applications</Button>
      <Button variant="quiet" disabled={busy} onClick={() => { setOpened(false); setConfirm(false); setEditing(false); setError('') }}>Close recruitment</Button>
    </>}
    {applicant && <RecruitmentDecisionDialog applicant={applicant} request={request} input={input}
      onClose={() => setApplicant(null)} onSaved={() => { setApplicant(null); void load() }}/>}
  </section>
}

function RecruitmentDecisionDialog({ applicant, request, input, onClose, onSaved }: {
  applicant: Applicant
  request: (input: unknown) => Promise<unknown>
  input: {organizationId:string; programId:string; locationId:string; occurrenceId:string}
  onClose: () => void
  onSaved: () => void
}) {
  const [outcome, setOutcome] = useState<Outcome>(applicant.decision?.outcome ?? 'next_step')
  const [message, setMessage] = useState(applicant.decision?.message ?? '')
  const {send, busy, error, retry} = useWorkspaceCommand(request)
  const locked = busy || Boolean(retry)
  return <RecordDialog title="Review volunteer application" description={applicant.name} busy={busy}
    onClose={() => { if (!locked) onClose() }} footer={<>
      <Button variant="secondary" disabled={locked} onClick={onClose}>Cancel</Button>
      <Button disabled={locked || !message.trim()} onClick={() => void send({operation:'decideRecruitmentIntake', ...input,
        applicantId:applicant.id, expectedDecisionId:applicant.decision?.id ?? null, outcome, message}, onSaved)}>Save application decision</Button>
    </>}>
    <div className="workspace-form">
      <Select label="Application decision" value={outcome} options={outcomeOptions} disabled={locked}
        onValueChange={value => setOutcome(value as Outcome)}/>
      <Field label="Message for the volunteer" value={message} maxLength={500} disabled={locked}
        hint="The volunteer will see this message under My applications."
        onChange={event => setMessage(event.target.value)}/>
      <WorkspaceCommandError error={error} retry={retry}/>
    </div>
  </RecordDialog>
}
