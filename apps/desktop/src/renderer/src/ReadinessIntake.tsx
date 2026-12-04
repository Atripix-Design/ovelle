import { useEffect, useRef, useState } from 'react'
import { Autocomplete, Button, Select } from '@ovelle/ui'
import VolunteerSetup from './VolunteerSetup'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

type Scope = { organizationId: string; programId: string; locationId: string }
type Props = { request: (input: unknown) => Promise<unknown>; scope: Scope; occurrenceId: string; onOpened: (personId: string, roleId: string) => void; onQueued: () => void; onBusyChange: (busy: boolean) => void }
type Option = { id: string; name: string }
type VolunteerPage = { volunteers: { id: string; displayName: string }[]; nextCursor: string | null; truncated: boolean }

/** Preparing an assignment opens a case; the server still verifies eligibility and capacity. */
export default function ReadinessIntake({ request, scope, occurrenceId, onOpened, onQueued, onBusyChange }: Props) {
  const [roles, setRoles] = useState<Option[]>([]), [people, setPeople] = useState<Option[]>([])
  const [role, setRole] = useState(''), [person, setPerson] = useState(''), [search, setSearch] = useState('')
  const [cursor, setCursor] = useState<string | null>(null), [searchTerm, setSearchTerm] = useState('')
  const [addingVolunteer, setAddingVolunteer] = useState(false)
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [partialRoles, setPartialRoles] = useState(false)
  const [notice, setNotice] = useState('')
  const [searching, setSearching] = useState(false)
  const searchVersion = useRef(0)
  const { busy, error: commandError, retry, send } = useWorkspaceCommand(request)
  useEffect(() => { onBusyChange(busy || Boolean(retry)) }, [busy, retry, onBusyChange])
  useEffect(() => {
    let active = true
    setLoading(true); setError(''); setRoles([]); setPeople([]); setRole(''); setPerson(''); setCursor(null)
    ;(request({ operation: 'occurrence', ...scope, occurrenceId }) as Promise<{ roles: Option[]; truncated: boolean }>).then(occurrence => {
      if (!active) return
      setRoles(occurrence.roles); setPartialRoles(occurrence.truncated)
    }).catch(() => { if (active) setError('Could not load roles or volunteers for this shift.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [request, scope.organizationId, scope.programId, scope.locationId, occurrenceId])
  useEffect(() => {
    if (person) return
    let active = true
    const version = ++searchVersion.current
    const term = search.trim()
    setError(''); setPeople([]); setCursor(null)
    if (term.length === 1) { setSearching(false); return () => { active = false; if (searchVersion.current === version) searchVersion.current++ } }
    setSearching(true)
    const timer = window.setTimeout(() => {
      const query = term ? { operation: 'searchVolunteers', ...scope, search: term } : { operation: 'volunteers', ...scope }
      void (request(query) as Promise<VolunteerPage>).then(result => {
        if (!active) return
        setPeople(result.volunteers.map(item => ({ id: item.id, name: item.displayName })))
        setCursor(result.nextCursor); setSearchTerm(term)
      }).catch(() => { if (active) setError('Could not find volunteers. Try again.') })
        .finally(() => { if (active) setSearching(false) })
    }, 200)
    return () => { active = false; if (searchVersion.current === version) searchVersion.current++; window.clearTimeout(timer) }
  }, [request, scope.organizationId, scope.programId, scope.locationId, search, person])
  const loadMore = async () => {
    if (!cursor) return
    const version = searchVersion.current
    setSearching(true); setError('')
    try {
      const result = await request(searchTerm ? { operation: 'searchVolunteers', ...scope, search: searchTerm, cursor } : { operation: 'volunteers', ...scope, cursor }) as VolunteerPage
      if (version !== searchVersion.current) return
      setPeople(previous => [...previous, ...result.volunteers.map(item => ({ id: item.id, name: item.displayName }))]); setCursor(result.nextCursor)
    } catch { if (version === searchVersion.current) setError('Could not load more volunteers. Try again.') }
    finally { if (version === searchVersion.current) setSearching(false) }
  }
  const open = () => {
    void send({ operation: 'openReadiness', ...scope, occurrenceId, roleId: role, personId: person }, () => {
      setNotice('Review the volunteer’s requirements below to complete the assignment.')
      onOpened(person, role)
    })
  }
  return <div className="workflow-card workspace-form">
    <h3>Add a volunteer</h3>
    <p>Choose a volunteer and role, then review their requirements before assigning them.</p>
    <div className="readiness-fields">
      <Autocomplete label="Volunteer" value={search} placeholder="Search by name" maxLength={100} emptyMessage={search.trim().length === 1 ? "Type at least 2 characters" : "No matches found"} options={people.map(item => ({ value: item.id, label: item.name }))} loading={searching} disabled={loading || busy || !!retry} onChange={value => { setSearch(value); setPerson(''); setNotice('') }} onSelect={option => { setSearch(option.label); setPerson(option.value); setSearching(false); setNotice('') }} />
      <Select label="Role" value={role} disabled={loading || busy || !!retry} onValueChange={value => { setRole(value); setNotice('') }} options={[{ value: '', label: 'Choose role' }, ...roles.map(item => ({ value: item.id, label: item.name }))]} />
    </div>
    {cursor && !person && <Button variant="quiet" disabled={searching || busy} onClick={() => void loadMore()}>Load more volunteers</Button>}
    {partialRoles && <p>Only some roles are available in this view.</p>}
    <div className="live-actions"><Button disabled={loading || busy || !!retry || !person || !role} onClick={open}>Continue</Button>
      <Button variant="secondary" disabled={loading || busy || !!retry || !person || !role} onClick={() =>
        void send({ operation: 'joinWaitlist', ...scope, occurrenceId, roleId: role, personId: person }, () => {
          setNotice('Volunteer added to the waitlist.')
          onQueued()
        })}>Add to waitlist</Button>
      <Button variant="secondary" disabled={busy || !!retry} onClick={() => setAddingVolunteer(true)}>New volunteer</Button></div>
    {addingVolunteer && <VolunteerSetup request={request} scope={scope} onClose={() => setAddingVolunteer(false)}
      onSaved={created => { setAddingVolunteer(false); setPeople(previous => [...previous.filter(item => item.id !== created.id), { id: created.id, name: created.displayName }]); setPerson(created.id); setSearch(created.displayName) }} />}
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    <WorkspaceCommandError error={commandError} retry={retry} />
  </div>
}
