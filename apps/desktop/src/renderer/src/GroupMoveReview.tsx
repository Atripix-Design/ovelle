import { useEffect, useState } from 'react'
import { Button, LoadingBoundary, Select } from '@ovelle/ui'
import type { Scope, Shift } from './WorkspaceRecords'

export type MoveRequest = {
  id: string; outcome: 'pending'|'approved'|'declined'; preferredDate: string | null; preferredRole: string | null
  targetTitle: string | null; targetRole: string | null; targetStartsAt: number | null
}
type Role = { id: string; name: string }
const day = 86_400_000

export default function GroupMoveReview({ move, request, scope, sourceId, sourceRole, confirmedPlaces, disabled, onDecision }: {
  move: MoveRequest; request: (input: unknown) => Promise<unknown>; scope: Scope
  sourceId: string; sourceRole: string; confirmedPlaces: number; disabled: boolean
  onDecision: (decision: 'approved'|'declined', occurrenceId: string | null, roleId: string | null) => void
}) {
  const [editing, setEditing] = useState(false)
  const [targets, setTargets] = useState<Shift[]>([])
  const [occurrenceId, setOccurrenceId] = useState('')
  const [roleId, setRoleId] = useState('')
  const [roles, setRoles] = useState<Role[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const { organizationId, programId, locationId } = scope

  useEffect(() => {
    if (!editing) return
    if (!move.preferredDate) { setOccurrenceId(sourceId); return }
    const date = Date.parse(move.preferredDate + 'T00:00:00Z')
    let active = true
    setError(''); setLoading(true)
    const schedule = request({ operation: 'schedule', organizationId, programId, locationId,
      from: date - day, until: date + 2 * day }) as Promise<{ occurrences: Shift[] }>
    void schedule.then(data => {
      if (active) setTargets(data.occurrences.filter(shift => shift.status === 'published' && shift.startsAt > Date.now()))
    }).catch(() => { if (active) setError('Could not load published shifts for the requested date.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [editing, move.preferredDate, sourceId, organizationId, programId, locationId, request])

  useEffect(() => {
    setRoleId(''); setRoles([])
    if (!editing || !occurrenceId) return
    let active = true
    setError(''); setLoading(true)
    void (request({ operation: 'occurrence', organizationId, programId, locationId, occurrenceId }) as Promise<{ roles: Role[] }>)
      .then(data => {
        if (active) setRoles(data.roles.filter(role =>
          role.name.toLowerCase() === (move.preferredRole ?? sourceRole).toLowerCase()))
      }).catch(() => { if (active) setError('Could not load roles for the selected shift.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [editing, occurrenceId, move.preferredRole, sourceRole, organizationId, programId, locationId, request])

  return <div className="workspace-form">
    <p>Group change requested{move.preferredDate ? ` for ${move.preferredDate}` : ''}
      {move.preferredRole ? ` · Requested role ${move.preferredRole}` : ''}.</p>
    {confirmedPlaces > 0 && <p>Resolve confirmed assignments on the original roster before moving this booking. Use assignment cancellation for volunteers who can rejoin. Existing attendance stays with the original shift.</p>}
    {!editing && <Button variant="secondary" disabled={disabled || confirmedPlaces > 0}
      onClick={() => setEditing(true)}>Choose destination</Button>}
    {editing && <LoadingBoundary loading={loading} label="Loading destinations">
      {error && <p role="alert">{error}</p>}
      {move.preferredDate && <Select label="Destination shift" value={occurrenceId} disabled={disabled || loading}
        onValueChange={setOccurrenceId} options={[{ value: '', label: 'Choose published shift' },
          ...targets.map(shift => ({ value: shift.id, label: `${shift.title} · ${new Date(shift.startsAt).toLocaleString()}` }))]}/>}
      {occurrenceId && <Select label="Destination role" value={roleId} onValueChange={setRoleId} disabled={disabled || loading}
        options={[{ value: '', label: 'Choose role' }, ...roles.map(role => ({ value: role.id, label: role.name }))]}/>}
      {roleId && <p>Approval closes the original signup link. Create a new link at the destination to invite volunteers there.</p>}
      <Button disabled={disabled || loading || confirmedPlaces > 0 || !occurrenceId || !roleId}
        onClick={() => onDecision('approved', occurrenceId, roleId)}>Approve group move</Button>
      <Button variant="quiet" disabled={disabled} onClick={() => { setEditing(false); setOccurrenceId(''); setLoading(false) }}>Close destination picker</Button>
    </LoadingBoundary>}
    <Button variant="secondary" disabled={disabled} onClick={() => onDecision('declined', null, null)}>Decline group move</Button>
  </div>
}
