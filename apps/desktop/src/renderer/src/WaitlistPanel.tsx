import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, DateTimePicker, Field, LoadingBoundary } from '@ovelle/ui'
import { localDateTime, localDateTimeMs } from './schedule-dates'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

type Scope = { organizationId: string; programId: string; locationId: string }
type Entry = {
  id: string; personId: string; roleId: string; name: string; role: string
  readiness: string | null; state: 'waiting'|'offered'|'assigned'|'withdrawn'
  offerId: string | null; offerExpiresAt: number | null
}
type Queue = { entries: Entry[]; nextCursor: string | null }
type Request = (input: unknown) => Promise<unknown>
const hour = 3_600_000

export default function WaitlistPanel({ request, scope, occurrenceId, startsAt, revision, connected, onChanged }: {
  request: Request; scope: Scope; occurrenceId: string; startsAt: number; revision: number
  connected: boolean; onChanged: () => void
}) {
  const [opened, setOpened] = useState(false)
  const [queue, setQueue] = useState<Queue | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [draft, setDraft] = useState<{ entryId: string; deadline: string } | null>(null)
  const [link, setLink] = useState<{ offerId: string; url: string } | null>(null)
  const [contact, setContact] = useState<{ entry: Entry; email: string } | null>(null)
  const [removal, setRemoval] = useState<{ entry: Entry; reason: string } | null>(null)
  const [notice, setNotice] = useState('')
  const generation = useRef(0)
  const { busy, error, send, retry } = useWorkspaceCommand(request)
  const disabled = loading || busy || !!retry
  const deadline = draft ? localDateTimeMs(draft.deadline) : NaN
  const now = Date.now()
  const validDeadline = deadline > now && deadline <= startsAt && deadline <= now + 7 * 24 * hour
  const { organizationId, programId, locationId } = scope
  const load = useCallback(async (cursor?: string) => {
    const current = ++generation.current
    setLoading(true)
    setLoadError(false)
    try {
      const data = await request({ operation: 'waitlist', organizationId, programId, locationId, occurrenceId, ...(cursor ? { cursor } : {}) }) as Queue
      if (current === generation.current) setQueue(previous =>
        cursor && previous ? { ...data, entries: [...previous.entries, ...data.entries] } : data)
    } catch {
      if (current === generation.current) setLoadError(true)
    } finally {
      if (current === generation.current) setLoading(false)
    }
  }, [request, organizationId, programId, locationId, occurrenceId])
  useEffect(() => {
    if (opened) void load()
    return () => { generation.current++ }
  }, [opened, revision, load])

  return <section className="workflow-card" aria-label="Waitlist and replacement offers">
    <Button variant="secondary" aria-expanded={opened} disabled={disabled} onClick={() => setOpened(value => !value)}>Waitlist</Button>
    {opened && <>
      {loadError && <p role="alert">The waitlist could not load.</p>}
      <Button variant="quiet" disabled={disabled} onClick={() => { onChanged() }}>Refresh coverage</Button>
      {!connected && <p>Sign in to send replacement links.</p>}
      {notice && <p role="status">{notice}</p>}
      <WorkspaceCommandError error={error} retry={retry} />
      <LoadingBoundary loading={loading} label="Loading waitlist">
        {queue && <>
          {!queue.entries.length && <p>Use Add volunteer to put someone on the waitlist for a role.</p>}
          {queue.entries.map(entry => <section key={entry.id} className="workspace-form" aria-label={entry.name}>
            <h3>{entry.name}</h3>
            <p>{entry.role} · {entry.state === 'assigned' ? 'Assigned' : entry.state === 'offered' ? 'Offer open'
              : entry.state === 'withdrawn' ? 'Removed' : entry.readiness === 'ready' ? 'Waiting · Ready' : 'Waiting · Requirements pending'}</p>
            {entry.offerExpiresAt !== null && <p>Offer expires {new Date(entry.offerExpiresAt).toLocaleString()}.</p>}
            {entry.state === 'waiting' && entry.readiness === 'ready' && startsAt > Date.now() && connected &&
              <Button variant="secondary" disabled={disabled} onClick={() => {
                setContact(null); setRemoval(null); setDraft({ entryId: entry.id, deadline: localDateTime(Math.min(startsAt, Date.now() + 24 * hour)) })
              }}>Offer a place</Button>}
            {draft?.entryId === entry.id && <form onSubmit={event => {
              event.preventDefault()
              if (!validDeadline) return
              void send<{ id: string }>({ operation: 'offerWaitlist', ...scope, waitlistId: entry.id, expiresAt: deadline }, result => {
                setDraft(null); setContact({ entry: { ...entry, offerId: result.id }, email: '' }); setNotice('One place held for this offer.'); onChanged()
              })
            }}>
              <DateTimePicker label="Offer deadline" value={draft.deadline} disabled={disabled}
                onValueChange={value => setDraft({ ...draft, deadline: value })} />
              <p>Choose a deadline within seven days and no later than the shift starts.</p>
              <Button type="submit" disabled={disabled || !validDeadline}>Hold place</Button>
              <Button variant="quiet" disabled={disabled} onClick={() => setDraft(null)}>Cancel offer setup</Button>
            </form>}
            {entry.offerId && connected && contact?.entry.id !== entry.id &&
              <Button variant="secondary" disabled={disabled} onClick={() => {
                setDraft(null); setRemoval(null); setContact({ entry, email: '' })
              }}>Create replacement link</Button>}
            {contact?.entry.id === entry.id && <form onSubmit={event => {
              event.preventDefault()
              if (!contact.email.trim() || !contact.entry.offerId) return
              const offerId = contact.entry.offerId
              void send<{ url: string }>({ operation: 'createVolunteerInvitation', ...scope, occurrenceId,
                personId: entry.personId, roleId: entry.roleId, offerId, email: contact.email }, result => {
                setLink({ offerId, url: result.url }); setContact(null); setNotice('Replacement link created.')
              })
            }}>
              <Field label="Volunteer’s verified email" type="email" value={contact.email} maxLength={254} disabled={disabled}
                onChange={event => setContact({ ...contact, email: event.target.value })}/>
              <Button type="submit" disabled={disabled || !contact.email.trim()}>Generate private link</Button>
              <Button variant="quiet" disabled={disabled} onClick={() => setContact(null)}>Close link setup</Button>
            </form>}
            {link && link.offerId === entry.offerId && <>
              <Field label="Private replacement link" value={link.url} readOnly onFocus={event => event.target.select()}/>
              <p>Share this link with the volunteer. They sign in to accept the held place.</p>
            </>}
            {(entry.state === 'waiting' || entry.state === 'offered') &&
              <Button variant="quiet" disabled={disabled} onClick={() => {
                setContact(null); setDraft(null); setRemoval({ entry, reason: '' })
              }}>Remove from waitlist</Button>}
            {removal?.entry.id === entry.id && <form onSubmit={event => {
              event.preventDefault()
              if (!removal.reason.trim()) return
              void send({ operation: 'leaveWaitlist', ...scope, waitlistId: entry.id, reason: removal.reason }, () => {
                setRemoval(null); setNotice('Volunteer removed from the waitlist.'); onChanged()
              })
            }}>
              <Field label="Reason for removal" value={removal.reason} maxLength={2000} disabled={disabled}
                onChange={event => setRemoval({ ...removal, reason: event.target.value })}/>
              <Button type="submit" disabled={disabled || !removal.reason.trim()}>Confirm removal</Button>
              <Button variant="quiet" disabled={disabled} onClick={() => setRemoval(null)}>Keep on waitlist</Button>
            </form>}
          </section>)}
          {queue.nextCursor && <Button variant="secondary" disabled={disabled} onClick={() => void load(queue.nextCursor!)}>Load more</Button>}
        </>}
      </LoadingBoundary>
    </>}
  </section>
}

export function CancelRosterAssignment({ request, scope, assignmentId, onSaved, onClose }: {
  request: Request; scope: Scope; assignmentId: string; onSaved: () => void; onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const { busy, error, send, retry } = useWorkspaceCommand(request)
  return <form className="workspace-form" onSubmit={event => {
    event.preventDefault()
    if (!reason.trim()) return
    void send({ operation: 'cancelAssignment', ...scope, assignmentId, reason }, onSaved)
  }}>
    <Field label="Reason for canceling assignment" value={reason} maxLength={2000} disabled={busy || !!retry}
      onChange={event => setReason(event.target.value)}/>
    <Button type="submit" disabled={busy || !!retry || !reason.trim()}>Confirm assignment cancellation</Button>
    <Button variant="quiet" disabled={busy || !!retry} onClick={onClose}>Keep assignment</Button>
    <WorkspaceCommandError error={error} retry={retry}/>
  </form>
}
