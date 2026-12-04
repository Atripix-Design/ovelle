import { useEffect, useState } from 'react'
import { Button, Field, LoadingBoundary, RecordDialog, RecordRow } from '@ovelle/ui'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

export type Structure = { id: string; name: string; version?: number }
export type Organization = Structure & { contactEmail: string | null; timeZone: string; version: number }
type Editor = { kind: 'program' | 'location' | 'organization'; item?: Structure; organization?: Organization }
type Props = {
  organization: Structure
  programs: Structure[]
  locations: Structure[]
  programId: string
  showGroupSignupPolicy: boolean
  request: (input: unknown) => Promise<unknown>
  onDirectory: (id: string) => void
  onSchedule: (id: string) => void
  onSaved: (kind: Editor['kind'], item: Structure) => void
}

export function StructureDialog({ editor, organizationId, request, onClose, onSaved }: {
  editor: Editor; organizationId: string; request: Props['request']; onClose: () => void; onSaved: Props['onSaved']
}) {
  const { kind, item, organization } = editor
  const [name, setName] = useState(item?.name ?? '')
  const [email, setEmail] = useState(organization?.contactEmail ?? '')
  const [zone, setZone] = useState(organization?.timeZone ?? '')
  const { send, busy, error, retry } = useWorkspaceCommand(request)
  const verb = item ? 'Save changes' : `Create ${kind}`
  const title = `${item ? 'Edit' : 'New'} ${kind}`
  const save = () => {
    const noun = kind === 'program' ? 'Program' : kind === 'location' ? 'Location' : 'Organization'
    const input = { operation: `${item ? 'update' : 'create'}${noun}`, organizationId, name: name.trim(),
      ...(item && { expectedVersion: item.version }),
      ...(item && kind === 'program' && { programId: item.id }),
      ...(item && kind === 'location' && { locationId: item.id }),
      ...(organization && { contactEmail: email.trim(), timeZone: zone.trim() }),
    }
    void send<Structure>(input, saved => onSaved(kind, saved))
  }
  const locked = busy || Boolean(retry)
  return <RecordDialog title={title} busy={busy} onClose={onClose} footer={<>
    <Button variant="secondary" disabled={locked} onClick={onClose}>Cancel</Button>
    <Button disabled={locked || !name.trim() || Boolean(item && item.version === undefined) || Boolean(organization && (!email.trim() || !zone.trim()))} onClick={save}>{verb}</Button>
  </>}>
    <div className="workspace-form">
      <Field label={`${kind[0].toUpperCase()}${kind.slice(1)} name`} value={name} disabled={locked} maxLength={120} onChange={e => setName(e.target.value)} />
      {organization && <>
        <Field label="Contact email" type="email" value={email} disabled={locked} onChange={e => setEmail(e.target.value)} />
        <Field label="Time zone" value={zone} disabled={locked} onChange={e => setZone(e.target.value)} />
      </>}
      <WorkspaceCommandError error={error} retry={retry} />
    </div>
  </RecordDialog>
}

export function WorkspaceAdministration({ organization, programs, locations, programId, showGroupSignupPolicy, request, onDirectory, onSchedule, onSaved }: Props) {
  const [editor, setEditor] = useState<Editor | null>(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  async function editOrganization() {
    setReading(true); setError('')
    try {
      const item = await request({ operation: 'organization', organizationId: organization.id }) as Organization
      setEditor({ kind: 'organization', item, organization: item })
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Organization details are unavailable.')
    } finally { setReading(false) }
  }
  return <div className="workspace-admin">
    <section className="workspace-panel">
      <RecordRow title="Organization" subtitle={organization.name} actions={<Button size="compact" variant="secondary" disabled={reading} onClick={() => void editOrganization()}>Edit organization</Button>} />
      {error && <p className="workspace-section-empty" role="alert">{error}</p>}
    </section>
    <section className="workspace-panel">
      <div className="workspace-panel-head"><h2>Programs</h2><Button size="compact" variant="secondary" onClick={() => setEditor({ kind: 'program' })}>New program</Button></div>
      <ul className="workspace-record-list">{programs.map(item => <li key={item.id}><RecordRow title={item.name} onOpen={() => onDirectory(item.id)}
        actions={<>
          <Button size="compact" variant="quiet" onClick={() => onDirectory(item.id)}>Open directory</Button>
          {item.version !== undefined && <Button size="compact" variant="secondary" onClick={() => setEditor({ kind: 'program', item })}>Edit program</Button>}
        </>} /></li>)}</ul>
      {!programs.length && <p className="workspace-section-empty">No programs yet.</p>}
    </section>
    <section className="workspace-panel">
      <div className="workspace-panel-head"><h2>Locations</h2><Button size="compact" variant="secondary" onClick={() => setEditor({ kind: 'location' })}>New location</Button></div>
      <ul className="workspace-record-list">{locations.map(item => <li key={item.id}><RecordRow title={item.name}
        actions={<>
          <Button size="compact" variant="quiet" disabled={!programId} onClick={() => onSchedule(item.id)}>Open schedule</Button>
          {item.version !== undefined && <Button size="compact" variant="secondary" onClick={() => setEditor({ kind: 'location', item })}>Edit location</Button>}
        </>} /></li>)}</ul>
      {!locations.length && <p className="workspace-section-empty">No service locations yet.</p>}
    </section>
    {showGroupSignupPolicy && <GroupSignupPolicy organizationId={organization.id} request={request}/>}
    {editor && <StructureDialog editor={editor} organizationId={organization.id} request={request} onClose={() => setEditor(null)} onSaved={(kind, item) => { setEditor(null); onSaved(kind, item) }} />}
  </div>
}

type GroupPolicy = { cutoffMinutes: number; version: number; canEdit: boolean }

function GroupSignupPolicy({ organizationId, request }: { organizationId: string; request: Props['request'] }) {
  const [policy, setPolicy] = useState<GroupPolicy | null>(null)
  const [minutes, setMinutes] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const command = useWorkspaceCommand(request)
  useEffect(() => {
    let active = true
    void (request({ operation: 'groupSignupPolicy', organizationId }) as Promise<GroupPolicy>).then(result => {
      if (active) { setPolicy(result); setMinutes(String(result.cutoffMinutes)); setError('') }
    }, () => { if (active) setError('The group signup policy could not be loaded.') })
    return () => { active = false }
  }, [organizationId, request, revision])
  const cutoffMinutes = Number(minutes)
  const valid = /^\d+$/.test(minutes) && cutoffMinutes >= 0 && cutoffMinutes <= 10080
  const locked = command.busy || !!command.retry
  return <section className="workspace-panel" aria-label="Group signup policy">
    <div className="workspace-panel-head"><h2>Group signup policy</h2>
      <Button variant="secondary" size="compact" disabled={locked} onClick={() => { setPolicy(null); setError(''); setNotice(''); setRevision(value => value + 1) }}>Refresh policy</Button>
    </div>
    {error && <p role="alert">{error}</p>}
    <LoadingBoundary loading={!policy && !error} label="Loading group signup policy"><div className="workspace-form">
      {policy && <p>{policy.cutoffMinutes === 0 ? 'New signup links close when the shift starts.' : `New signup links close ${policy.cutoffMinutes} minutes before the shift starts.`}</p>}
      {policy?.canEdit && <form className="workspace-form" onSubmit={event => {
        event.preventDefault()
        if (locked || !valid || cutoffMinutes === policy.cutoffMinutes) return
        setNotice('')
        void command.send<Omit<GroupPolicy, 'canEdit'>>({ operation: 'updateGroupSignupPolicy', organizationId, cutoffMinutes, expectedVersion: policy.version },
          result => { setPolicy({ ...result, canEdit: policy.canEdit }); setMinutes(String(result.cutoffMinutes)); setNotice('Group signup policy saved.') })
      }}>
        <Field label="Minutes before the shift starts" value={minutes} onChange={event => setMinutes(event.target.value)}
          inputMode="numeric" maxLength={5} hint="Enter 0 to close signup when the shift starts. The maximum is 10,080 minutes." disabled={locked}/>
        <p>Links last up to seven days. Existing links keep their cutoff. Staff can still review requests already submitted.</p>
        <Button type="submit" disabled={locked || !valid || cutoffMinutes === policy.cutoffMinutes}>{command.busy ? 'Saving…' : 'Save group signup policy'}</Button>
      </form>}
      {notice && <p role="status">{notice}</p>}
      <WorkspaceCommandError error={command.error} retry={command.retry}/>
    </div></LoadingBoundary>
  </section>
}
