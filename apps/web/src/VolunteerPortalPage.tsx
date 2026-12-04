import { VolunteerSupport } from './VolunteerSupport'
import VolunteerAvailability from './VolunteerAvailability'
import { VolunteerAccommodations } from './VolunteerAccommodations'
import { VolunteerIncidentReport } from './VolunteerIncidentReport'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Button, DateTimePicker, Field, LoadingBoundary } from '@ovelle/ui'
import {
  acceptInvitation, emailPreferences, formatVolunteerTime, ledGroupBookings, placementCalendarHref, placements, previewInvitation, shiftUpdates, submitVolunteerHours,
  previewGroupSignup, requestGroupRelease, requestGroupSignup, takeVolunteerInvite, updateEmailPreference, volunteerSession, VolunteerRequestError,
  type GroupSignup, type Invitation, type Placement, type ShiftUpdate, type VolunteerEmailPreference,
} from './volunteer-portal-client'
import { RecognitionPreference } from './RecognitionPreference'
import './desktop-approval.css'

const initialSignupLink = takeVolunteerInvite(window.location, window.history)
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
const emailKind = {
  shift_confirmed: 'Shift confirmed', shift_changed: 'Shift updated', shift_canceled: 'Shift canceled',
  hours_approved: 'Hours approved', hours_adjusted: 'Hours adjusted', hours_clarification: 'Hours need clarification', hours_declined: 'Hours declined',
} as const
const emailState = {
  queued: 'Queued', sending: 'Sending', retry: 'Waiting to retry', accepted: 'Accepted by email service',
  failed: 'Email failed', unknown: 'Delivery could not be confirmed', skipped: 'Email skipped',
} as const

export default function VolunteerPortalPage() {
  const [signupLink, setSignupLink] = useState(initialSignupLink)
  const invitationToken = signupLink?.kind === 'invitation' ? signupLink.token : null
  const groupToken = signupLink?.kind === 'group' ? signupLink.token : null
  const [csrf, setCsrf] = useState<string|null|undefined>()
  const [groupSignup, setGroupSignup] = useState<GroupSignup|null>(null)
  const releaseAttempts = useRef(new Map<string, { count: number; key: string }>())
  const [releasePending, setReleasePending] = useState<string|null>(null)
  const [releaseError, setReleaseError] = useState('')
  const [invitation, setInvitation] = useState<Invitation|null>(null)
  const [rows, setRows] = useState<Placement[]|null>(null)
  const [updates, setUpdates] = useState<ShiftUpdate[]|null>([])
  const [groups, setGroups] = useState<Awaited<ReturnType<typeof ledGroupBookings>>|null>({ bookings: [], truncated: false })
  const [email, setEmail] = useState<VolunteerEmailPreference|null>(null)
  const [emailPending, setEmailPending] = useState(false)
  const [emailError, setEmailError] = useState('')
  const [loading, setLoading] = useState(true)
  const [joining, setJoining] = useState(false)
  const [error, setError] = useState('')
  const [linkError, setLinkError] = useState('')
  const [joined, setJoined] = useState(false)
  const refreshSequence = useRef(0)
  const linkSequence = useRef(0)
  useEffect(() => {
    function selectLink() {
      const nextLink = takeVolunteerInvite(window.location, window.history)
      if (!nextLink) return
      linkSequence.current++
      refreshSequence.current++
      setSignupLink(nextLink)
      setLoading(true); setJoining(false); setJoined(false); setError(''); setLinkError('')
      setInvitation(null); setGroupSignup(null)
    }
    window.addEventListener('hashchange', selectLink)
    return () => window.removeEventListener('hashchange', selectLink)
  }, [])
  const load = useCallback(async (skipInvitation: boolean) => {
    const sequence = ++refreshSequence.current
    try {
      const csrf = await volunteerSession()
      const [placementsResult, updatesResult, groupResult, emailResult] = csrf
        ? await Promise.all([placements(), shiftUpdates().catch(() => null), ledGroupBookings().catch(() => null), emailPreferences().catch(() => null)])
        : [null, { updates: [] }, { bookings: [], truncated: false }, null]
      let preview: Invitation|null = null, warning = ''
      if (csrf && invitationToken && !skipInvitation) {
        try { preview = await previewInvitation(csrf, invitationToken) }
        catch { warning = 'This invitation is unavailable. Check that you signed in with the invited email or ask the coordinator for a new link.' }
      }
      let signup: GroupSignup|null = null
      if (csrf && groupToken) {
        try { signup = await previewGroupSignup(csrf, groupToken) }
        catch { warning = 'This group signup link is unavailable. Ask the coordinator for a current link.' }
      }
      if (sequence !== refreshSequence.current) return
      setGroupSignup(signup)
      setCsrf(csrf); setRows(placementsResult?.placements ?? null); setUpdates(updatesResult?.updates ?? null)
      setGroups(groupResult)
      setEmail(emailResult)
      setInvitation(preview); setLinkError(warning)
    } catch {
      if (sequence !== refreshSequence.current) return
      // An account change can occur in another tab while shifts are refreshing.
      setCsrf(undefined); setRows(null); setUpdates([]); setInvitation(null); setLinkError('')
      setGroups(null); setGroupSignup(null)
      setEmail(null)
      setError('Your shifts could not load. Check your connection and try again.')
    } finally {
      if (sequence === refreshSequence.current) setLoading(false)
    }
  }, [groupToken, invitationToken, signupLink])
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
    const sequence = linkSequence.current
    setJoining(true); setLinkError('')
    try {
      await acceptInvitation(csrf, invitationToken)
      if (sequence !== linkSequence.current) return
      setJoined(true); setInvitation(null)
      void check(true)
    } catch (failure) {
      if (sequence !== linkSequence.current) return
      setLinkError(failure instanceof VolunteerRequestError && failure.status === 409
        ? 'A place is no longer available. Ask your coordinator about another shift.'
        : 'Your shift could not be confirmed. Check with your coordinator or retry.')
    } finally { if (sequence === linkSequence.current) setJoining(false) }
  }
  async function joinGroup() {
    if (!csrf || !groupToken || joining || !groupSignup) return
    const sequence = linkSequence.current
    setJoining(true); setLinkError('')
    try {
      const { status } = await requestGroupSignup(csrf, groupToken)
      if (sequence === linkSequence.current) setGroupSignup({ ...groupSignup, status })
    } catch {
      if (sequence === linkSequence.current) setLinkError('Your request could not be saved. Refresh shifts to check the link or contact the coordinator.')
    } finally { if (sequence === linkSequence.current) setJoining(false) }
  }
  async function askForRelease(groupId: string, count: number) {
    if (!csrf || releasePending) return
    setReleasePending(groupId); setReleaseError('')
    const previousAttempt = releaseAttempts.current.get(groupId)
    const key = previousAttempt?.count === count ? previousAttempt.key : crypto.randomUUID()
    releaseAttempts.current.set(groupId, { count, key })
    try {
      const { changeRequest } = await requestGroupRelease(csrf, groupId, count, key)
      releaseAttempts.current.delete(groupId)
      setGroups(previous => previous && ({ ...previous, bookings: previous.bookings.map(group =>
        group.id === groupId ? { ...group, changeRequest } : group) }))
    } catch {
      setReleaseError('Your release request could not be saved. Refresh shifts and try again.')
    } finally { setReleasePending(null) }
  }
  async function toggleEmail() {
    if (!csrf || !email || emailPending) return
    setEmailPending(true)
    setEmailError('')
    try { setEmail(await updateEmailPreference(csrf, !email.enabled)) }
    catch { setEmailError('Your email preference could not be saved. Refresh your shifts and try again.') }
    finally { setEmailPending(false) }
  }
  return <main className="desktop-approval signin-page">
    <div className="desktop-approval-brand">ovelle</div>
    <section className="desktop-approval-card" aria-labelledby="volunteer-title">
      <h1 id="volunteer-title">My volunteer shifts</h1>
      <p><a href="/volunteer/opportunities">Find a volunteer opportunity</a></p>
      {csrf === null && <>
        <p>{groupToken
          ? 'Sign in with a verified account. Then return here and check sign-in.'
          : 'Sign in with the email address your coordinator used. Then return here and check sign-in.'}</p>
        <p><a href="/account/sign-in" target="_blank" rel="noopener noreferrer">Sign in</a>{' or '}
          <a href="/account/sign-in?intent=sign-up" target="_blank" rel="noopener noreferrer">Create an account</a></p>
        <Button disabled={loading} onClick={() => void check()}>Check sign-in</Button>
      </>}
      {error && <p role="alert">{error}</p>}
      {linkError && <p role="alert">{linkError}</p>}
      {joined && <p role="status">Shift confirmed.</p>}
      {(csrf || error) && <Button variant="secondary" disabled={loading || joining || emailPending} onClick={() => void check()}>Refresh shifts</Button>}
      {(csrf || csrf === undefined && loading) && <LoadingBoundary loading={loading} label="Loading your shifts">
        {invitation && !invitation.accepted && <section aria-label="Shift invitation">
          <ShiftDetails shift={invitation}/>
          {invitation.offerDeadline !== undefined && <p>Accept by {formatVolunteerTime(invitation.offerDeadline, invitation.timeZone)}.</p>}
          <Button disabled={joining || emailPending} onClick={() => void join()}>{joining ? 'Confirming…' : invitation.replacement ? 'Accept replacement offer' : 'Confirm shift'}</Button>
        </section>}
        {groupSignup && <section aria-label="Group signup">
          <h2>{groupSignup.title}</h2>
          <p>{formatVolunteerTime(groupSignup.startsAt, groupSignup.timeZone)}</p>
          {groupSignup.status === 'open' && <>
            {groupSignup.signupClosesAt !== undefined && <p>Sign up by {formatVolunteerTime(groupSignup.signupClosesAt, groupSignup.timeZone)} ({groupSignup.timeZone}).</p>}
            <p>Request a group place. The coordinator will receive your verified contact and review your eligibility.</p>
            <Button disabled={joining} onClick={() => void joinGroup()}>{joining ? 'Requesting…' : 'Request a place'}</Button>
          </>}
          {groupSignup.status === 'requested' && <p role="status">Request sent. Check My volunteer shifts after the coordinator reviews it.</p>}
          {groupSignup.status === 'confirmed' && <p role="status">The coordinator confirmed your group place.</p>}
          {groupSignup.status === 'closed' && <p>Signup for this shift has closed.</p>}
          {groupSignup.status === 'filled' && <p>All group places have been assigned.</p>}
        </section>}
        {csrf && <VolunteerAccommodations key={'adjustments:' + csrf} csrf={csrf}/>}
        {csrf && <VolunteerIncidentReport key={csrf} csrf={csrf}/>}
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
          {releaseError && <p role="alert">{releaseError}</p>}
          {groups.truncated && <p>Showing the 100 most recent bookings.</p>}
          {groups.bookings.map(group => {
            const change = group.changeRequest
            const placeLabel = change?.requestedPlaces === 1 ? 'place' : 'places'
            return <section key={group.id} aria-label={group.name}>
              <h3>{group.name}</h3>
              <p>{group.organization} · {group.shift} · {group.role} · {formatVolunteerTime(group.startsAt, group.timeZone)}</p>
              <p>{group.confirmedPlaces} confirmed · {group.heldPlaces} held</p>
              {change && <p role="status">
                {change.outcome === 'pending' ? `Release requested for ${change.requestedPlaces} ${placeLabel}. Waiting for the coordinator.`
                  : change.outcome === 'approved' ? `Release approved. ${change.requestedPlaces} ${placeLabel} returned to the shift.`
                    : 'Release declined by the coordinator.'}
              </p>}
              {group.canRequestRelease && group.changeRequest?.outcome !== 'pending' &&
                <Button variant="secondary" disabled={releasePending !== null} onClick={() => void askForRelease(group.id, group.heldPlaces)}>Ask to release unused places</Button>}
              {group.confirmedPlaces > group.members.length && <p>Showing the first 100 confirmed participants.</p>}
              {!!group.members.length && <ul>{group.members.map((person, position) => <li key={`${person.name}:${position}`}>
                {person.name} · {person.readiness === 'ready' ? 'Ready' : person.readiness === 'blocked' ? 'Needs coordinator review' : 'Requirements pending'}
              </li>)}</ul>}
            </section>
          })}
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
        {csrf && <RecognitionPreference key={'recognition:' + csrf} csrf={csrf} />}
        {csrf && <VolunteerSupport key={'support:' + csrf} csrf={csrf} />}
        {csrf && <VolunteerAvailability key={'availability:' + csrf} csrf={csrf}/>}
        {csrf && <section aria-labelledby="volunteer-email" className="desktop-approval-account">
          <h2 id="volunteer-email">Email updates</h2>
          {!email || !email.available ? <p>Email updates are unavailable.</p>
            : <p>Receive shift changes and hours decisions at your verified account email.</p>}
          {email && (email.available || email.enabled) && <Button variant="secondary" disabled={joining || emailPending}
            onClick={() => void toggleEmail()}>{email.enabled ? 'Turn off email updates' : 'Enable email updates'}</Button>}
          {emailError && <p role="alert">{emailError}</p>}
          {!!email?.activity.length && <ul>
            {email.activity.map(item => <li key={item.id}>
              <strong>{emailState[item.state]}</strong>{' · '}{emailKind[item.kind]}{' · '}{item.title}
            </li>)}
          </ul>}
        </section>}
      </LoadingBoundary>}
    </section>
  </main>
}
