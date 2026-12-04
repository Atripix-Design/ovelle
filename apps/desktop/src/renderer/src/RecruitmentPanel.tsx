import { useState } from 'react'
import { Button, LoadingBoundary } from '@ovelle/ui'
import type { IntakeField, IntakeForm, ReviewedIntake } from '../../../../shared/recruitment-intake'
import RecruitmentIntakeEditor from './RecruitmentIntakeEditor'

type Review = {
  listed: boolean
  canManage: boolean
  form?: IntakeForm
  applicants: { id: string; name: string; email: string; status: 'pending'|'confirmed'; intake?: ReviewedIntake }[]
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
            <strong>{person.name}</strong> · {person.email} · {person.status === 'confirmed' ? 'Confirmed' : 'Awaiting review'}
            {!!person.intake?.responses.length && <dl aria-label={`Application answers from ${person.name}`}>
              {person.intake.responses.map(({ label, answer }) => <div key={label}>
                <dt>{label}</dt><dd>{typeof answer === 'boolean' ? (answer ? 'Yes' : 'No') : answer ?? 'Skipped'}</dd>
              </div>)}
            </dl>}
          </li>)}</ul>
        </>}
      </LoadingBoundary>
      <Button variant="secondary" disabled={busy} onClick={() => void load()}>Refresh applications</Button>
      <Button variant="quiet" disabled={busy} onClick={() => { setOpened(false); setConfirm(false); setEditing(false); setError('') }}>Close recruitment</Button>
    </>}
  </section>
}
