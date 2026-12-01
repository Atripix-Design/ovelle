import { useState } from 'react'
import { Button, Field, RecordDialog, RecordRow } from '@ovelle/ui'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

export type Structure = { id: string; name: string; version?: number }
export type Organization = Structure & { contactEmail: string | null; timeZone: string; version: number }
type Editor = { kind: 'program' | 'location' | 'organization'; item?: Structure; organization?: Organization }
type Props = {
  organization: Structure
  programs: Structure[]
  locations: Structure[]
  programId: string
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

export function WorkspaceAdministration({ organization, programs, locations, programId, request, onDirectory, onSchedule, onSaved }: Props) {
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
    {editor && <StructureDialog editor={editor} organizationId={organization.id} request={request} onClose={() => setEditor(null)} onSaved={(kind, item) => { setEditor(null); onSaved(kind, item) }} />}
  </div>
}
