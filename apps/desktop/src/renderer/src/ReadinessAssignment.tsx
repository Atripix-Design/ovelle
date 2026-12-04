import { useRef, useState } from 'react'
import { Button, Field, Select } from '@ovelle/ui'

type Props = { request: (input: unknown) => Promise<unknown>; identity: { organizationId: string; programId: string; locationId: string; occurrenceId: string; roleId: string; personId: string }; name: string; connected: boolean; onAssigned: () => void; onBusyChange: (busy: boolean) => void }

const availabilityMessage = {
  loading: 'Checking volunteer availability…',
  fits: 'This shift fits the volunteer’s shared availability.',
  conflicts: 'This shift falls outside the volunteer’s shared availability.',
  unknown: 'Availability is unknown for this shift.',
  failed: 'Availability could not be checked.',
} as const

/** The server rechecks readiness, capacity and permissions at assignment time. */
export default function ReadinessAssignment({ request, identity, name, connected, onAssigned, onBusyChange }: Props) {
  const [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [invite, setInvite] = useState(false), [email, setEmail] = useState('')
  const [url, setUrl] = useState(''), [copied, setCopied] = useState(false)
  const [key, setKey] = useState<string | null>(null)
  const [groups, setGroups] = useState<{ id: string; name: string; heldPlaces: number; roleId: string; applicants: { id: string; name: string; email: string }[] }[]>([])
  const [applicantId, setApplicantId] = useState('')
  const [bookingId, setBookingId] = useState('')
  const [loadingGroups, setLoadingGroups] = useState(false)
  const groupLookup = useRef(0)
  const [availability, setAvailability] = useState<keyof typeof availabilityMessage>('unknown')
  const { roleId, personId, ...scope } = identity
  const applicants = groups.find(group => group.id === bookingId)?.applicants ?? []
  async function reviewAssignment() {
    setConfirm(true); setLoadingGroups(true); setGroups([]); setBookingId(''); setApplicantId('')
    const sequence = ++groupLookup.current
    if (connected) {
      setAvailability('loading')
      void request({ operation: 'assignmentAvailability', ...scope, personId }).then(result => {
        if (sequence !== groupLookup.current) return
        const status = (result as { status?: unknown } | null)?.status
        setAvailability(status === 'fits' || status === 'conflicts' || status === 'unknown' ? status : 'failed')
      }).catch(() => { if (sequence === groupLookup.current) setAvailability('failed') })
    }
    try {
      const result = await request({ operation: 'groupBookings', ...scope }) as { bookings: typeof groups }
      if (sequence === groupLookup.current) setGroups(result.bookings.filter(booking => booking.roleId === roleId && booking.heldPlaces > 0))
    } catch {
      // Staff without group roster access can still use general availability.
    } finally { if (sequence === groupLookup.current) setLoadingGroups(false) }
  }
  const assign = async () => {
    const attempt = key ?? crypto.randomUUID()
    setKey(attempt); setBusy(true); onBusyChange(true); setError('')
    try {
      const destination = applicantId ? { operation: 'admitGroupApplicant', ...scope, bookingId, personId, applicantId }
        : bookingId ? { operation: 'assignGroupPlace', ...scope, bookingId, personId }
          : { operation: 'assign', ...identity }
      await request({ ...destination, idempotencyKey: attempt })
      onAssigned()
    }
    catch { setError('The assignment could not be confirmed. Retry this request or reload the roster before starting over.') }
    finally { setBusy(false); onBusyChange(false) }
  }
  async function createInvite() {
    setBusy(true); onBusyChange(true); setError('')
    try {
      const result = await request({ operation: 'createVolunteerInvitation', ...identity, email, idempotencyKey: crypto.randomUUID() })
      if (!result || typeof result !== 'object' || !('url' in result) || typeof result.url !== 'string' ||
        !/^https:\/\/(?:dev\.)?ovelle\.org\/volunteer#[A-Za-z0-9_-]{43}$/.test(result.url)) throw new Error('Unavailable')
      setUrl(result.url)
    } catch { setError('The invitation could not be created. Check the address and confirm that this published shift is still upcoming.') }
    finally { setBusy(false); onBusyChange(false) }
  }
  async function copyInvite() {
    try { await navigator.clipboard.writeText(url); setCopied(true) }
    catch { setError('Select the invitation link and copy it manually.') }
  }
  return <div className="live-actions">
    {!invite && (!confirm
      ? <Button disabled={busy} onClick={() => void reviewAssignment()}>Review assignment</Button>
      : <div className="workflow-card">
        <p>Assign {name} to this role? Current readiness and capacity will be checked again.</p>
        {connected && <p role="status">{availabilityMessage[availability]}</p>}
        {groups.length > 0 && <Select label="Place to assign" value={bookingId} onValueChange={id => { setBookingId(id); setApplicantId('') }}
          disabled={busy || !!key} options={[{ value: '', label: 'General availability' },
            ...groups.map(booking => ({ value: booking.id, label: `${booking.name} · ${booking.heldPlaces} held` }))]}/>}
        {applicants.length > 0 && <>
          <Select label="Group signup request" value={applicantId} onValueChange={setApplicantId}
            disabled={busy || !!key} options={[{ value: '', label: 'No signup request' },
              ...applicants.map(applicant => ({ value: applicant.id, label: `${applicant.name} · ${applicant.email}` }))]}/>
          {applicantId && <p>Verify that this request belongs to {name} before linking the account to the assignment.</p>}
        </>}
        {loadingGroups && <p role="status">Checking group places…</p>}
        <Button disabled={busy} onClick={() => void assign()}>{key ? 'Retry assignment' : 'Confirm assignment'}</Button>
        <Button variant="secondary" disabled={busy} onClick={() => { groupLookup.current++; setConfirm(false); setKey(null) }}>Close</Button>
      </div>)}
    {connected && !confirm && !invite && <Button variant="secondary" disabled={busy} onClick={() => setInvite(true)}>Invite volunteer</Button>}
    {invite && <div className="workflow-card">
      {url ? <><p>Send this private link to the volunteer’s invited email. They can confirm if a place is available.</p>
        <Field label="Private signup link" value={url} readOnly onFocus={event => event.target.select()}/>
        <Button variant="secondary" onClick={() => void copyInvite()}>{copied ? 'Copied' : 'Copy link'}</Button></>
        : <><Field label="Volunteer email" type="email" autoComplete="off" maxLength={254} value={email}
          disabled={busy} onChange={event => setEmail(event.target.value)}/>
          <Button disabled={busy || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())} onClick={() => void createInvite()}>Create signup link</Button></>}
      <Button variant="secondary" disabled={busy} onClick={() => { setInvite(false); setUrl(''); setEmail(''); setCopied(false); setError('') }}>Close invitation</Button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </div>
}
