import { useRef, useState } from 'react'
import { Button, Field, Select } from '@ovelle/ui'

type Props = { request: (input: unknown) => Promise<unknown>; identity: { organizationId: string; programId: string; locationId: string; occurrenceId: string; roleId: string; personId: string }; name: string; inviteEnabled: boolean; onAssigned: () => void; onBusyChange: (busy: boolean) => void }

/** The server rechecks readiness, capacity and permissions at assignment time. */
export default function ReadinessAssignment({ request, identity, name, inviteEnabled, onAssigned, onBusyChange }: Props) {
  const [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [invite, setInvite] = useState(false), [email, setEmail] = useState('')
  const [url, setUrl] = useState(''), [copied, setCopied] = useState(false)
  const [key, setKey] = useState<string | null>(null)
  const [groups, setGroups] = useState<{ id: string; name: string; heldPlaces: number; roleId: string }[]>([])
  const [bookingId, setBookingId] = useState('')
  const [loadingGroups, setLoadingGroups] = useState(false)
  const groupLookup = useRef(0)
  const { roleId, personId, ...scope } = identity
  async function reviewAssignment() {
    setConfirm(true); setLoadingGroups(true); setGroups([]); setBookingId('')
    const sequence = ++groupLookup.current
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
      await request(bookingId ? { operation: 'assignGroupPlace', ...scope, bookingId, personId, idempotencyKey: attempt }
        : { operation: 'assign', ...identity, idempotencyKey: attempt })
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
        {groups.length > 0 && <Select label="Place to assign" value={bookingId} onValueChange={setBookingId}
          disabled={busy || !!key} options={[{ value: '', label: 'General availability' },
            ...groups.map(booking => ({ value: booking.id, label: `${booking.name} · ${booking.heldPlaces} held` }))]}/>}
        {loadingGroups && <p role="status">Checking group places…</p>}
        <Button disabled={busy} onClick={() => void assign()}>{key ? 'Retry assignment' : 'Confirm assignment'}</Button>
        <Button variant="secondary" disabled={busy} onClick={() => { groupLookup.current++; setConfirm(false); setKey(null) }}>Close</Button>
      </div>)}
    {inviteEnabled && !confirm && !invite && <Button variant="secondary" disabled={busy} onClick={() => setInvite(true)}>Invite volunteer</Button>}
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
