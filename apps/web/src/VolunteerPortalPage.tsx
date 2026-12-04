import { VolunteerCalendarInvitations } from './VolunteerCalendarInvitations'
import { CalendarSubscription } from './CalendarSubscription'
import { VolunteerSupport } from './VolunteerSupport'
import VolunteerAvailability from './VolunteerAvailability'
import { VolunteerAccommodations } from './VolunteerAccommodations'
import { VolunteerIncidentReport } from './VolunteerIncidentReport'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Button, DatePicker, DateTimePicker, Field, LoadingBoundary } from '@ovelle/ui'
import {
  acceptInvitation, emailPreferences, formatVolunteerTime, ledGroupBookings, placementCalendarHref, placements, previewInvitation, shiftUpdates, submitVolunteerHours,
  previewGroupSignup, requestGroupChange, requestGroupMove, requestGroupSignup, takeVolunteerInvite, updateEmailPreference, volunteerSession, VolunteerRequestError,
  type GroupChangeKind, type GroupSignup, type Invitation, type Placement, type ShiftUpdate, type VolunteerEmailPreference,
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
  shift_reminder: 'Shift reminder', waitlist_offer: 'Waitlist offer',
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
  const groupChangeAttempts = useRef(new Map<string, { kind: GroupChangeKind; count: number; key: string }>())
  const [increase, setIncrease] = useState<{ booking: string; places: string } | null>(null)
  const [moveDraft, setMoveDraft] = useState<{ booking: string; date: string; role: string; key: string } | null>(null)
  const [changePending, setChangePending] = useState<string|null>(null)
  const [changeError, setChangeError] = useState('')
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
  async function askForChange(groupId: string, kind: GroupChangeKind, count: number) {
    if (!csrf || changePending) return
    setChangePending(groupId); setChangeError('')
    const previousAttempt = groupChangeAttempts.current.get(groupId)
    const key = previousAttempt?.kind === kind && previousAttempt.count === count ? previousAttempt.key : crypto.randomUUID()
    groupChangeAttempts.current.set(groupId, { kind, count, key })
    try {
      const { changeRequest } = await requestGroupChange(csrf, groupId, kind, count, key)
      groupChangeAttempts.current.delete(groupId)
      setIncrease(null)
      setGroups(previous => previous && ({ ...previous, bookings: previous.bookings.map(group =>
        group.id === groupId ? { ...group, changeRequest } : group) }))
    } catch {
      setChangeError('Your booking change request could not be saved. Refresh shifts and try again.')
    } finally { setChangePending(null) }
  }
  async function askForMove() {
    if (!csrf || !moveDraft || changePending || (!moveDraft.date && !moveDraft.role.trim())) return
    const { booking, date, role, key } = moveDraft
    setChangePending(booking); setChangeError('')
    try {
      const { moveRequest } = await requestGroupMove(csrf, booking, date || null, role.trim() || null, key)
      setGroups(previous => previous && ({ ...previous, bookings: previous.bookings.map(group =>
        group.id === booking ? { ...group, moveRequest } : group) }))
      setMoveDraft(null)
    } catch { setChangeError('Your group move request could not be saved. Refresh shifts and try again.') }
    finally { setChangePending(null) }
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
          {changeError && <p role="alert">{changeError}</p>}
          {groups.truncated && <p>Showing the 100 most recent bookings.</p>}
          {groups.bookings.map(group => {
            const change = group.changeRequest
            const placeLabel = change?.requestedPlaces === 1 ? 'place' : 'places'
            const increasePlaces = Number(increase?.places)
            const validIncrease = !!increase && /^[1-9]\d{0,5}$/.test(increase.places) && increasePlaces <= 100_000
            return <section key={group.id} aria-label={group.name}>
              <h3>{group.name}</h3>
              <p>{group.organization} · {group.shift} · {group.role} · {formatVolunteerTime(group.startsAt, group.timeZone)}</p>
              <p>{group.reservedPlaces} reserved · {group.confirmedPlaces} confirmed · {group.heldPlaces} held</p>
              {change?.kind === 'increase' && <p role="status">
                {change.outcome === 'pending' ? `Capacity increase requested for ${change.requestedPlaces} ${placeLabel}. Waiting for the coordinator.`
                  : change.outcome === 'approved' ? `Capacity increase approved. ${change.requestedPlaces} ${placeLabel} added to the reservation.`
                    : 'Capacity increase declined by the coordinator.'}
              </p>}
              {change?.kind === 'release' && <p role="status">
                {change.outcome === 'pending' ? `Release requested for ${change.requestedPlaces} ${placeLabel}. Waiting for the coordinator.`
                  : change.outcome === 'approved' ? `Release approved. ${change.requestedPlaces} ${placeLabel} returned to the shift.`
                    : 'Release declined by the coordinator.'}
              </p>}
              {group.canRequestRelease && group.changeRequest?.outcome !== 'pending' && group.moveRequest?.outcome !== 'pending' &&
                <Button variant="secondary" disabled={changePending !== null} onClick={() => void askForChange(group.id, 'release', group.heldPlaces)}>Ask to release unused places</Button>}
              {group.canRequestIncrease && change?.outcome !== 'pending' && group.moveRequest?.outcome !== 'pending' && (increase?.booking === group.id
                ? <form onSubmit={event => { event.preventDefault(); if (validIncrease) void askForChange(group.id, 'increase', increasePlaces) }}>
                  <Field label="Additional group places" inputMode="numeric" value={increase.places}
                    onChange={event => setIncrease({ booking: group.id, places: event.target.value })} maxLength={6} disabled={changePending !== null}/>
                  <Button type="submit" disabled={!validIncrease || changePending !== null}>Send capacity increase request</Button>
                  <Button variant="quiet" disabled={changePending !== null} onClick={() => setIncrease(null)}>Cancel request setup</Button>
                </form>
                : <Button variant="secondary" disabled={changePending !== null} onClick={() =>
                  setIncrease({ booking: group.id, places: '' })}>Ask for more places</Button>)}
              {group.moveRequest?.outcome === 'pending' && <p role="status">Group move requested. Waiting for the coordinator.</p>}
              {group.moveRequest?.outcome === 'declined' && <p role="status">Group move declined by the coordinator.</p>}
              {group.moveRequest?.outcome === 'approved' && <p role="status">Group move approved.
                {group.moveRequest.targetTitle && ` ${group.moveRequest.targetTitle} · ${group.moveRequest.targetRole}`}
                {group.moveRequest.targetStartsAt && ` · ${formatVolunteerTime(group.moveRequest.targetStartsAt, group.timeZone)}`}</p>}
              {group.canRequestIncrease && change?.outcome !== 'pending' && group.moveRequest?.outcome !== 'pending' &&
                (moveDraft?.booking === group.id ? <form onSubmit={event => { event.preventDefault(); void askForMove() }}>
                  <p>Enter a preferred date, role, or both. The coordinator confirms an eligible shift in the same program and location.</p>
                  <DatePicker label="Preferred shift date" value={moveDraft.date} disabled={changePending !== null}
                    onValueChange={date => setMoveDraft({ ...moveDraft, date, key: crypto.randomUUID() })}/>
                  <Field label="Preferred role name" value={moveDraft.role} maxLength={200} disabled={changePending !== null}
                    onChange={event => setMoveDraft({ ...moveDraft, role: event.target.value, key: crypto.randomUUID() })}/>
                  <Button type="submit" disabled={changePending !== null || (!moveDraft.date && !moveDraft.role.trim())}>Send group move request</Button>
                  <Button variant="quiet" disabled={changePending !== null} onClick={() => setMoveDraft(null)}>Cancel move request setup</Button>
                </form> : <Button variant="secondary" disabled={changePending !== null} onClick={() =>
                  setMoveDraft({ booking: group.id, date: '', role: '', key: crypto.randomUUID() })}>Ask to change date or role</Button>)}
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
        {csrf && <CalendarSubscription key={'calendar:' + csrf} csrf={csrf} />}
        {csrf && rows && <VolunteerCalendarInvitations key={'calendar-invitations:' + csrf} csrf={csrf} placements={rows}/>}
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
