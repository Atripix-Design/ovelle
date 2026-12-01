import { useState } from 'react'
import { Button, Field, RecordDialog, RecordRow } from '@ovelle/ui'
import { Initials } from './WorkspaceRecords'
import type { Scope, Volunteer } from './WorkspaceRecords'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

/** Search supports staff review. A name alone is insufficient to establish identity. */
export default function VolunteerSetup({ request, scope, person, onSaved, onClose }: {
  request: (input: unknown) => Promise<unknown>; scope: Scope; person?: Volunteer
  onSaved: (person: Volunteer) => void; onClose: () => void
}) {
  const [name, setName] = useState(person?.displayName ?? '')
  const [matches, setMatches] = useState<{ volunteers: Volunteer[]; truncated: boolean } | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [searching, setSearching] = useState(false)
  const [readError, setReadError] = useState('')
  const { busy: saving, error, retry, send } = useWorkspaceCommand(request)
  const busy = saving || searching
  const search = async () => {
    setSearching(true); setReadError(''); setMatches(null)
    try {
      const result = await request({ operation: 'searchVolunteers', ...scope, search: name.trim() }) as NonNullable<typeof matches>
      setMatches(result)
    } catch { setReadError('Could not search volunteers in this scope.') }
    finally { setSearching(false) }
  }
  const save = () => {
    const displayName = name.trim()
    const input = person ? { operation: 'updateVolunteer', ...scope, personId: person.id, expectedName: person.displayName, displayName }
      : { operation: 'createVolunteer', ...scope, displayName }
    void send<{ id: string }>(input, result => onSaved({ id: result.id, displayName }))
  }
  const locked = busy || Boolean(retry)
  return <RecordDialog title={person ? 'Edit volunteer' : confirm ? 'Review new volunteer' : 'New volunteer'} busy={busy} onClose={onClose} footer={<>
    <Button variant="secondary" disabled={locked} onClick={confirm ? () => setConfirm(false) : onClose}>{confirm ? 'Back' : 'Cancel'}</Button>
    {person ? <Button disabled={locked || !name.trim() || person.displayName === name.trim()} onClick={save}>Save changes</Button>
      : confirm ? <Button disabled={locked} onClick={save}>Confirm new volunteer</Button>
      : matches ? <Button disabled={locked || matches.truncated} onClick={() => setConfirm(true)}>Review new volunteer</Button>
      : <Button disabled={locked || name.trim().length < 2} onClick={() => void search()}>Search existing volunteers</Button>}
  </>}>
    <div className="workspace-form">
      {confirm ? <p>Create a new record for <strong>{name.trim()}</strong>?</p>
        : <Field label="Volunteer name" value={name} maxLength={100} disabled={locked} onChange={e => { setName(e.target.value); setMatches(null) }} />}
      {!confirm && matches && <section>
        <h3>Possible matches</h3>
        <ul className="workspace-record-list">{matches.volunteers.map(item => <li key={item.id}>
          <RecordRow title={item.displayName} leading={<Initials name={item.displayName} />} subtitle="Existing volunteer" />
        </li>)}</ul>
        <p>{matches.truncated ? 'Refine the search to see all possible matches.' : matches.volunteers.length ? 'Check that this is a different person before continuing.' : 'No matches found in this scope.'}</p>
      </section>}
      {readError && <p role="alert">{readError}</p>}
      <WorkspaceCommandError error={error} retry={retry} />
    </div>
  </RecordDialog>
}
