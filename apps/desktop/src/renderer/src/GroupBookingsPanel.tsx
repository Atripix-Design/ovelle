import GroupMoveReview, { type MoveRequest } from './GroupMoveReview'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button, Field, LoadingBoundary, Select } from '@ovelle/ui'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

type Booking = {
  id: string; name: string; role: string; reservedPlaces: number; heldPlaces: number; confirmedPlaces: number
  releasedAt: number | null; hasLeader: boolean; releaseRequested: boolean
  changeRequest?: { id: string; kind: 'release'|'increase'; outcome: 'pending'|'approved'|'declined'; requestedPlaces: number } | null; signupLinkId: string | null; signupClosesAt?: number | null; newSignupClosesAt?: number; canIssueSignupLink?: boolean
  moveRequest?: MoveRequest | null
  applicants: { id: string }[]
  members: { name: string; readiness: 'ready'|'pending'|'blocked' }[]
}
type GroupView = { bookings: Booking[]; truncated: boolean }
type Role = { id: string; name: string }

/** Manage a role-specific reservation from the shift roster. */
export default function GroupBookingsPanel({ request, scope, occurrenceId, leaderEnabled, revision, onChanged }: {
  request: (input: unknown) => Promise<unknown>
  scope: { organizationId: string; programId: string; locationId: string }
  occurrenceId: string
  leaderEnabled: boolean
  revision: number
  onChanged: () => void
}) {
  const region = useId()
  const [opened, setOpened] = useState(false)
  const [view, setView] = useState<GroupView|null>(null)
  const [roles, setRoles] = useState<Role[]>([])
  const [name, setName] = useState('')
  const [places, setPlaces] = useState('')
  const [roleId, setRoleId] = useState('')
  const [email, setEmail] = useState('')
  const [leaderFor, setLeaderFor] = useState<string|null>(null)
  const [releaseFor, setReleaseFor] = useState<string|null>(null)
  const [signupLink, setSignupLink] = useState<{ bookingId: string; id: string; url: string } | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)
  const { busy, error: commandError, send, retry } = useWorkspaceCommand(request)
  const input = { ...scope, occurrenceId }
  const loadVersion = useRef(0)
  const disabled = loading || busy || !!retry

  const { organizationId, programId, locationId } = scope
  const load = useCallback(async () => {
    const version = ++loadVersion.current
    const input = { organizationId, programId, locationId, occurrenceId }
    setLoading(true)
    setError('')
    try {
      const [data, shift] = await Promise.all([
        request({ operation: 'groupBookings', ...input }) as Promise<GroupView>,
        request({ operation: 'occurrence', ...input }) as Promise<{ roles: Role[] }>,
      ])
      if (version === loadVersion.current) { setView(data); setRoles(shift.roles) }
    } catch {
      if (version === loadVersion.current) setError('Group bookings could not load. Check your access and try again.')
    } finally { if (version === loadVersion.current) setLoading(false) }
  }, [request, organizationId, programId, locationId, occurrenceId])

  // Assignment and cancellation also change a booking from the shift roster.
  useEffect(() => {
    if (opened) void load()
    return () => { loadVersion.current++ }
  }, [opened, load, revision])

  function save(operation: string, fields: Record<string, unknown>, done: () => void) {
    void send({ operation, ...input, ...fields }, () => {
      done()
      onChanged()
    })
  }

  function createSignupLink(bookingId: string) {
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    const token = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
    void send<{ id: string; url: string }>({ operation: 'createGroupSignupLink', ...input, bookingId, token }, result => {
      setSignupLink({ ...result, bookingId })
      setNotice('Group signup link created.')
      onChanged()
    })
  }

  return <section className="workflow-card" aria-label="Group bookings">
    <Button variant="secondary" disabled={disabled} aria-expanded={opened} aria-controls={region}
      onClick={() => setOpened(!opened)}>Group bookings</Button>
    {opened && <div id={region}>
      {!error && <Button variant="quiet" disabled={disabled} onClick={() => void load()}>Refresh bookings</Button>}
      {error && <><p role="alert">{error}</p><Button variant="quiet" disabled={disabled} onClick={() => void load()}>Reload bookings</Button></>}
      {notice && <p role="status">{notice}</p>}
      <WorkspaceCommandError error={commandError} retry={retry}/>
      <LoadingBoundary loading={loading} label="Loading group bookings">
        {view && <>
          <form className="workspace-form" onSubmit={event => {
            event.preventDefault()
            if (!name.trim() || !roleId || !/^[1-9]\d{0,5}$/.test(places) || Number(places) > 100_000) return
            save('reserveGroupBooking', { roleId, name, places: Number(places) }, () => {
              setName(''); setPlaces(''); setNotice('Group places reserved.')
            })
          }}>
            <Field label="Group name" value={name} onChange={event => setName(event.target.value)} maxLength={120} disabled={disabled}/>
            <Select label="Role for reservation" disabled={disabled} value={roleId} onValueChange={setRoleId}
              options={[{ value: '', label: 'Choose role' }, ...roles.map(role => ({ value: role.id, label: role.name }))]}/>
            <Field label="Places to reserve" inputMode="numeric" value={places} onChange={event => setPlaces(event.target.value)} disabled={disabled}/>
            <Button type="submit" disabled={disabled || !name.trim() || !roleId || !/^[1-9]\d{0,5}$/.test(places) || Number(places) > 100_000}>Reserve places</Button>
          </form>
          {view.bookings.length === 0 && <p>No groups have reserved places for this shift.</p>}
          {!!view.bookings.length && <p>Use Add volunteer in the roster to review requirements and assign eligible volunteers to a group place.</p>}
          {view.bookings.map(booking => {
            const change = booking.changeRequest
            const placeLabel = change?.requestedPlaces === 1 ? 'place' : 'places'
            const isIncrease = change?.kind === 'increase'
            const decisionOperation = isIncrease ? 'decideGroupIncrease' : 'decideGroupRelease'
            const changeLabel = isIncrease ? 'capacity increase' : 'release'
            const staleRelease = !isIncrease && booking.heldPlaces !== change?.requestedPlaces
            return <section key={booking.id} className="workspace-form" aria-label={booking.name}>
              <h3>{booking.name}</h3>
              <p>{booking.role} · {booking.reservedPlaces} reserved · {booking.confirmedPlaces} assigned · {booking.heldPlaces} held</p>
              {booking.confirmedPlaces > booking.members.length && <p>Showing the first 100 confirmed participants.</p>}
              {!!booking.members.length && <ul>{booking.members.map((person, position) => <li key={`${person.name}:${position}`}>
                {person.name} · {person.readiness === 'ready' ? 'Ready' : person.readiness === 'blocked' ? 'Needs review' : 'Pending'}
              </li>)}</ul>}
              {booking.releasedAt !== null && <p>Unused places released.</p>}
              {booking.releasedAt === null && booking.heldPlaces > 0 && change?.outcome !== 'pending' && booking.moveRequest?.outcome !== 'pending' && !booking.releaseRequested && (
                releaseFor === booking.id ? <div className="live-actions">
                  <p>Return {booking.heldPlaces} unused places to the shift? Existing assignments stay on the roster.</p>
                  <Button disabled={disabled} onClick={() => save('releaseGroupPlaces', { bookingId: booking.id }, () => {
                    setReleaseFor(null); setNotice('Unused group places released.')
                  })}>Confirm release</Button>
                  <Button variant="quiet" disabled={disabled} onClick={() => setReleaseFor(null)}>Keep reservation</Button>
                </div> : <Button variant="secondary" disabled={disabled} onClick={() => setReleaseFor(booking.id)}>Release unused places</Button>
              )}
              {change?.outcome === 'pending' && <div className="live-actions">
                <p>{isIncrease ? `The group leader requested ${change.requestedPlaces} additional ${placeLabel}.`
                    : `The group leader requested the release of ${change.requestedPlaces} unused ${placeLabel}.`}</p>
                {staleRelease && <p>The hold count changed. Decline this request so the leader can review the new count.</p>}
                <Button disabled={disabled || staleRelease}
                  onClick={() => save(decisionOperation, { bookingId: booking.id, changeId: change.id, decision: 'approved' },
                    () => setNotice(isIncrease ? 'Group capacity increase approved.' : 'Group release approved.'))}>Approve {changeLabel} request</Button>
                <Button variant="secondary" disabled={disabled} onClick={() => save(decisionOperation, {
                  bookingId: booking.id, changeId: change.id, decision: 'declined',
                }, () => setNotice(isIncrease ? 'Group capacity increase declined.' : 'Group release declined.'))}>Decline {changeLabel} request</Button>
              </div>}
              {change?.outcome === 'approved' && <p>{isIncrease ? 'Capacity increase approved.' : 'Release request approved.'}</p>}
              {change?.outcome === 'declined' && <p>{isIncrease ? 'Capacity increase declined.' : 'Release request declined.'}</p>}
              {booking.moveRequest?.outcome === 'pending' && <GroupMoveReview key={booking.moveRequest.id} move={booking.moveRequest}
                request={request} scope={scope} sourceId={occurrenceId} sourceRole={booking.role} confirmedPlaces={booking.confirmedPlaces} disabled={disabled}
                onDecision={(decision, targetOccurrenceId, targetRoleId) => save('decideGroupMove', {
                  bookingId: booking.id, changeId: booking.moveRequest!.id, decision, targetOccurrenceId, targetRoleId,
                }, () => setNotice(decision === 'approved' ? 'Group move approved.' : 'Group move declined.'))}/>}
              {booking.moveRequest?.outcome === 'approved' && <p>Moved to {booking.moveRequest.targetTitle} · {booking.moveRequest.targetRole}.</p>}
              {booking.moveRequest?.outcome === 'declined' && <p>Group move request declined.</p>}
              {leaderEnabled && booking.releasedAt === null && <>
                {booking.signupLinkId ? <>
                  {booking.signupClosesAt && <p>Signup closes {new Date(booking.signupClosesAt).toLocaleString()} (device time).</p>}
                  {signupLink?.bookingId === booking.id && signupLink.id === booking.signupLinkId && <>
                    <Field label="Group signup link" value={signupLink.url} readOnly onFocus={event => event.target.select()}/>
                    <p>Share this link privately.</p>
                  </>}
                  <Button variant="secondary" disabled={disabled} onClick={() => save('revokeGroupSignupLink', {
                    bookingId: booking.id, linkId: booking.signupLinkId,
                  }, () => {
                    if (signupLink?.bookingId === booking.id) setSignupLink(null)
                    setNotice('Group signup link revoked.')
                  })}>Revoke signup link</Button>
                </> : booking.heldPlaces > 0 && (booking.canIssueSignupLink !== false ? <>
                  {booking.newSignupClosesAt && <p>A new link will close by {new Date(booking.newSignupClosesAt).toLocaleString()} (device time).</p>}
                  <Button variant="secondary" disabled={disabled} onClick={() => createSignupLink(booking.id)}>Create group signup link</Button>
                </> : <p>The signup deadline has passed for this shift.</p>)}
                {booking.applicants.length > 0 && <p>{booking.applicants.length} pending group {booking.applicants.length === 1 ? 'request' : 'requests'}. In Add volunteer, select the matching roster profile and review the group request before confirming.</p>}
              </>}
              {leaderEnabled && (leaderFor === booking.id ? <form onSubmit={event => {
                event.preventDefault()
                if (!email.trim()) return
                save('changeGroupLeader', { bookingId: booking.id, email }, () => {
                  setLeaderFor(null); setEmail(''); setNotice('Group roster access updated.')
                })
              }}>
                <Field label="Group leader’s verified email" type="email" value={email} maxLength={254}
                  onChange={event => setEmail(event.target.value)} disabled={disabled}/>
                <p>The leader can see this group’s confirmed participants and readiness in My volunteer shifts.</p>
                <Button type="submit" disabled={disabled || !email.trim()}>Grant roster access</Button>
                <Button variant="quiet" disabled={disabled} onClick={() => { setLeaderFor(null); setEmail('') }}>Cancel</Button>
              </form> : <div className="live-actions">
                <Button variant="secondary" disabled={disabled} onClick={() => { setLeaderFor(booking.id); setEmail('') }}>
                  {booking.hasLeader ? 'Change group leader' : 'Appoint group leader'}
                </Button>
                {booking.hasLeader && <Button variant="quiet" disabled={disabled}
                  onClick={() => save('changeGroupLeader', { bookingId: booking.id, email: null }, () => setNotice('Group roster access removed.'))}>Remove leader access</Button>}
              </div>)}
            </section>
          })}
          {view.truncated && <p>Showing the first 100 bookings for this shift.</p>}
        </>}
      </LoadingBoundary>
    </div>}
  </section>
}
