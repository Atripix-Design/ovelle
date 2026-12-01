import { useEffect, useState } from 'react'
import { Button, Field, Select } from '@ovelle/ui'
import VolunteerSetup from './VolunteerSetup'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

type Scope = { organizationId: string; programId: string; locationId: string }
type Props = { request: (input: unknown) => Promise<unknown>; scope: Scope; occurrenceId: string; onOpened: (personId: string, roleId: string) => void; onBusyChange: (busy: boolean) => void }
type Option = { id: string; name: string }
type VolunteerPage = { volunteers: { id: string; displayName: string }[]; nextCursor: string | null; truncated: boolean }

/** Preparing an assignment opens a case; the server still verifies eligibility and capacity. */
export default function ReadinessIntake({ request, scope, occurrenceId, onOpened, onBusyChange }: Props) {
  const [roles, setRoles] = useState<Option[]>([]), [people, setPeople] = useState<Option[]>([])
  const [role, setRole] = useState(''), [person, setPerson] = useState(''), [search, setSearch] = useState('')
  const [cursor, setCursor] = useState<string | null>(null), [searchTerm, setSearchTerm] = useState('')
  const [addingVolunteer, setAddingVolunteer] = useState(false)
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [partialRoles, setPartialRoles] = useState(false)
  const [notice, setNotice] = useState('')
  const { busy, error: commandError, retry, send } = useWorkspaceCommand(request)
  useEffect(() => { onBusyChange(busy || Boolean(retry)) }, [busy, retry, onBusyChange])
  useEffect(() => {
    let active = true
    setLoading(true); setError(''); setRoles([]); setPeople([]); setRole(''); setPerson(''); setCursor(null)
    Promise.all([
      request({ operation: 'occurrence', ...scope, occurrenceId }) as Promise<{ roles: Option[]; truncated: boolean }>,
      request({ operation: 'volunteers', ...scope }) as Promise<VolunteerPage>,
    ]).then(([occurrence, volunteers]) => {
      if (!active) return
      setRoles(occurrence.roles); setPeople(volunteers.volunteers.map(item => ({ id: item.id, name: item.displayName })))
      setPartialRoles(occurrence.truncated); setCursor(volunteers.nextCursor)
    }).catch(() => { if (active) setError('Could not load roles or volunteers for this shift.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [request, scope.organizationId, scope.programId, scope.locationId, occurrenceId])
  const findPeople = async (next?: string) => {
    const term = next ? searchTerm : search.trim()
    setLoading(true); setError('')
    try {
      const result = await request(term
        ? { operation: 'searchVolunteers', ...scope, search: term, ...(next ? { cursor: next } : {}) }
        : { operation: 'volunteers', ...scope, ...(next ? { cursor: next } : {}) }) as VolunteerPage
      const options = result.volunteers.map(item => ({ id: item.id, name: item.displayName }))
      setPeople(previous => next ? [...previous, ...options] : options)
      setCursor(result.nextCursor); setSearchTerm(term)
      if (!next) setPerson('')
    } catch { setError('Could not find volunteers. Try again.') }
    finally { setLoading(false) }
  }
  const open = () => {
    void send({ operation: 'openReadiness', ...scope, occurrenceId, roleId: role, personId: person }, () => {
      setNotice('Volunteer added to the list below. Review their requirements to complete the assignment.')
      onOpened(person, role)
    })
  }
  return <div className="workflow-card workspace-form">
    <h3>Add a volunteer</h3>
    <p>Choose a volunteer and role, then review their requirements before assigning them.</p>
    <div className="workspace-inline-fields">
      <Field label="Find volunteer" value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void findPeople() } }} />
      <Button variant="secondary" disabled={loading || busy} onClick={() => void findPeople()}>Search</Button>
    </div>
    <Select label="Volunteer" value={person} disabled={loading || busy || !!retry} onValueChange={value => { setPerson(value); setNotice('') }} options={[{ value: '', label: 'Choose volunteer' }, ...people.map(item => ({ value: item.id, label: item.name }))]} />
    {cursor && <Button variant="quiet" disabled={loading || busy} onClick={() => void findPeople(cursor)}>Load more volunteers</Button>}
    <Select label="Role" value={role} disabled={loading || busy || !!retry} onValueChange={value => { setRole(value); setNotice('') }} options={[{ value: '', label: 'Choose role' }, ...roles.map(item => ({ value: item.id, label: item.name }))]} />
    {partialRoles && <p>Only some roles are available in this view.</p>}
    <div className="live-actions"><Button disabled={loading || busy || !!retry || !person || !role} onClick={open}>Continue</Button>
      <Button variant="secondary" disabled={busy || !!retry} onClick={() => setAddingVolunteer(true)}>New volunteer</Button></div>
    {addingVolunteer && <VolunteerSetup request={request} scope={scope} onClose={() => setAddingVolunteer(false)}
      onSaved={created => { setAddingVolunteer(false); setPeople(previous => [...previous.filter(item => item.id !== created.id), { id: created.id, name: created.displayName }]); setPerson(created.id) }} />}
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    <WorkspaceCommandError error={commandError} retry={retry} />
  </div>
}
