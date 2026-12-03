import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Button, DateTimePicker, Field, LoadingBoundary } from '@ovelle/ui'
import {
  acceptInvitation, formatVolunteerTime, ledGroupBookings, placementCalendarHref, placements, previewInvitation, shiftUpdates, submitVolunteerHours,
  takeVolunteerInvite, volunteerSession, VolunteerRequestError,
  type Invitation, type Placement, type ShiftUpdate,
} from './volunteer-portal-client'
import './desktop-approval.css'

const invitationToken = takeVolunteerInvite(window.location, window.history)
const minute = 60_000
const sampleLayout: Placement = {
  id: 'loading', title: 'Community service shift', organizationName: 'Organization',
  role: 'Volunteer', startsAt: 0, endsAt: minute, timeZone: 'UTC', assignmentStatus: 'confirmed',
  checkedInAt: null, checkedOutAt: null, hoursState: null, approvedMinutes: null,
}

function localValue(value: number) {
  return new Date(value - new Date(value).getTimezoneOffset() * minute).toISOString().slice(0, 16)
}

function parseLocalValue(value: string) {
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) && localValue(ms) === value ? ms : NaN
}

function ShiftDetails({ shift }: { shift: Invitation|Placement }) {
  return <>
    <h2>{shift.title}</h2>
    <p>{shift.organizationName} · {shift.role}</p>
    <p>{formatVolunteerTime(shift.startsAt, shift.timeZone)} – {formatVolunteerTime(shift.endsAt, shift.timeZone)} ({shift.timeZone})</p>
  </>
}

function VolunteerHoursForm({ csrf, placement, onSubmitted }: { csrf: string; placement: Placement; onSubmitted: () => void }) {
  const [start, setStart] = useState(() => localValue(placement.checkedInAt!))
  const [end, setEnd] = useState(() => localValue(placement.checkedOutAt!))
  const [breaks, setBreaks] = useState('0')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const startAt = parseLocalValue(start), endAt = parseLocalValue(end), breakMinutes = Number(breaks)
  const intervalOk = Number.isSafeInteger(startAt) && Number.isSafeInteger(endAt) && endAt > startAt
  const breakOk = /^\d+$/.test(breaks) && Number.isSafeInteger(breakMinutes) && intervalOk && breakMinutes * minute < endAt - startAt
  function validate() {
    if (!intervalOk) return 'Choose an end time after your start time.'
    if (!breakOk) return 'Enter whole break minutes shorter than your recorded service time.'
    return ''
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const problem = validate()
    setError(problem)
    if (problem) return
    setBusy(true)
    try { await submitVolunteerHours(csrf, placement.id, { startAt, endAt, breakMinutes }); onSubmitted() }
    catch {
      setError('We could not submit your time. Refresh your shifts to see if it was already submitted, or ask your coordinator for help.')
    } finally { setBusy(false) }
  }

  return <form className="account-fields" onSubmit={event => void submit(event)} noValidate>
    <p>Check your actual service time. Times in this form use your device’s time zone.</p>
    <DateTimePicker hourCycle="h12" label="Hours start" value={start} onValueChange={setStart} disabled={busy}/>
    <DateTimePicker hourCycle="h12" label="Hours end" value={end} onValueChange={setEnd} disabled={busy}/>
    <Field label="Unpaid break minutes" inputMode="numeric" value={breaks} onChange={event => setBreaks(event.target.value)} disabled={busy}/>
    {breakOk && <p>{(endAt - startAt) / minute - breakMinutes} minutes for review</p>}
    {error && <p role="alert">{error}</p>}
    <Button type="submit" disabled={busy}>{busy ? 'Submitting…' : 'Submit hours'}</Button>
  </form>
}

const status = {
  pending: 'Hours awaiting review',
  clarification: 'Contact your coordinator to clarify your hours',
  approved: 'Hours approved',
  rejected: 'Hours declined',
} as const
const updateLabel = { confirmed: 'Shift confirmed', changed: 'Shift updated', canceled: 'Shift canceled' } as const
const updateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export default function VolunteerPortalPage() {
  const [csrf, setCsrf] = useState<string|null|undefined>()
  const [invitation, setInvitation] = useState<Invitation|null>(null)
  const [rows, setRows] = useState<Placement[]|null>(null)
  const [updates, setUpdates] = useState<ShiftUpdate[]|null>([])
  const [groups, setGroups] = useState<Awaited<ReturnType<typeof ledGroupBookings>>|null>({ bookings: [], truncated: false })
  const [loading, setLoading] = useState(true)
  const [joining, setJoining] = useState(false)
  const [error, setError] = useState('')
  const [linkError, setLinkError] = useState('')
  const [joined, setJoined] = useState(false)
  const refreshSequence = useRef(0)
  const load = useCallback(async (skipInvitation: boolean) => {
    const sequence = ++refreshSequence.current
    try {
      const csrf = await volunteerSession()
      const [placementsResult, updatesResult, groupResult] = csrf
        ? await Promise.all([placements(), shiftUpdates().catch(() => null), ledGroupBookings().catch(() => null)])
        : [null, { updates: [] }, { bookings: [], truncated: false }]
      let preview: Invitation|null = null, warning = ''
      if (csrf && invitationToken && !skipInvitation) {
        try { preview = await previewInvitation(csrf, invitationToken) }
        catch { warning = 'This invitation is unavailable. Check that you signed in with the invited email or ask the coordinator for a new link.' }
      }
      if (sequence !== refreshSequence.current) return
      setCsrf(csrf); setRows(placementsResult?.placements ?? null); setUpdates(updatesResult?.updates ?? null)
      setGroups(groupResult)
      setInvitation(preview); setLinkError(warning)
    } catch {
      if (sequence !== refreshSequence.current) return
      // An account change can occur in another tab while shifts are refreshing.
      setCsrf(undefined); setRows(null); setUpdates([]); setInvitation(null); setLinkError('')
      setGroups(null)
      setError('Your shifts could not load. Check your connection and try again.')
    } finally {
      if (sequence === refreshSequence.current) setLoading(false)
    }
  }, [])
  useEffect(() => {
    void load(false)
    return () => { refreshSequence.current++ }
  }, [load])
  function check(skipInvitation = joined) {
    setLoading(true); setError('')
    return load(skipInvitation)
  }
  async function join() {
    if (!csrf || !invitationToken || joining) return
    setJoining(true); setLinkError('')
    try {
      await acceptInvitation(csrf, invitationToken)
      setJoined(true); setInvitation(null)
      void check(true)
    } catch (failure) {
      setLinkError(failure instanceof VolunteerRequestError && failure.status === 409
        ? 'A place is no longer available. Ask your coordinator about another shift.'
        : 'Your shift could not be confirmed. Check with your coordinator or retry.')
    } finally { setJoining(false) }
  }
  return <main className="desktop-approval signin-page">
    <div className="desktop-approval-brand">ovelle</div>
    <section className="desktop-approval-card" aria-labelledby="volunteer-title">
      <h1 id="volunteer-title">My volunteer shifts</h1>
      <p><a href="/volunteer/opportunities">Find a volunteer opportunity</a></p>
      {csrf === null && <>
        <p>Sign in with the email address your coordinator used. Then return here and check sign-in.</p>
        <p><a href="/account/sign-in" target="_blank" rel="noopener noreferrer">Sign in</a>{' or '}
          <a href="/account/sign-in?intent=sign-up" target="_blank" rel="noopener noreferrer">Create an account</a></p>
        <Button disabled={loading} onClick={() => void check()}>Check sign-in</Button>
      </>}
      {error && <p role="alert">{error}</p>}
      {linkError && <p role="alert">{linkError}</p>}
      {joined && <p role="status">Shift confirmed.</p>}
      {(csrf || error) && <Button variant="secondary" disabled={loading || joining} onClick={() => void check()}>Refresh shifts</Button>}
      {(csrf || csrf === undefined && loading) && <LoadingBoundary loading={loading} label="Loading your shifts">
        {invitation && !invitation.accepted && <section aria-label="Shift invitation">
          <ShiftDetails shift={invitation}/>
          <Button disabled={joining} onClick={() => void join()}>{joining ? 'Confirming…' : 'Confirm shift'}</Button>
        </section>}
        {csrf && updates === null && <p role="status">Shift updates could not load. Refresh your shifts to try again.</p>}
        {csrf && updates && updates.length > 0 && <section aria-labelledby="shift-updates" className="desktop-approval-account">
          <h2 id="shift-updates">Shift updates</h2>
          <ul>
            {updates.map(update => <li key={`${update.placementId}:${update.sequence}`}>
              <strong>{updateLabel[update.kind]}</strong>{' · '}{update.title}{' · '}
              <time dateTime={new Date(update.occurredAt).toISOString()}>{updateTime.format(update.occurredAt)}</time>
            </li>)}
          </ul>
        </section>}
        {csrf && groups === null && <p role="status">Group bookings could not load. Refresh your shifts to try again.</p>}
        {csrf && groups && groups.bookings.length > 0 && <section aria-labelledby="led-groups" className="desktop-approval-account">
          <h2 id="led-groups">Groups you lead</h2>
          {groups.truncated && <p>Showing the 100 most recent bookings.</p>}
          {groups.bookings.map(group => <section key={group.id} aria-label={group.name}>
            <h3>{group.name}</h3>
            <p>{group.organization} · {group.shift} · {group.role} · {formatVolunteerTime(group.startsAt, group.timeZone)}</p>
            <p>{group.confirmedPlaces} confirmed · {group.heldPlaces} held</p>
            {group.confirmedPlaces > group.members.length && <p>Showing the first 100 confirmed participants.</p>}
            {!!group.members.length && <ul>{group.members.map((person, position) => <li key={`${person.name}:${position}`}>
              {person.name} · {person.readiness === 'ready' ? 'Ready' : person.readiness === 'blocked' ? 'Needs coordinator review' : 'Requirements pending'}
            </li>)}</ul>}
          </section>)}
        </section>}
        {rows?.length === 0 && <p>You have no confirmed shifts. Open a private signup link from your coordinator to get started.</p>}
        {(rows ?? [sampleLayout]).map(row => <section key={row.id} aria-label={row.title} className="desktop-approval-account">
          <ShiftDetails shift={row}/>
          <p><a href={placementCalendarHref(row.id)} download="ovelle-shift.ics">
            {row.assignmentStatus === 'canceled' ? 'Download calendar cancellation' : 'Download calendar event'}
          </a></p>
          {row.assignmentStatus === 'canceled' ? <p>Canceled</p> : row.hoursState ? <p>{status[row.hoursState]}{row.approvedMinutes === null ? '' : ` · ${row.approvedMinutes} minutes`}</p>
            : row.checkedInAt !== null && row.checkedOutAt !== null && csrf
              ? <VolunteerHoursForm csrf={csrf} placement={row} onSubmitted={() => void check()}/>
              : <p>Confirmed. Submit hours after your coordinator records check-out.</p>}
        </section>)}
      </LoadingBoundary>}
    </section>
  </main>
}
