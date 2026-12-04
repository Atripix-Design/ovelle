import { VolunteerCalendarInvitations } from './VolunteerCalendarInvitations'
import { CalendarSubscription } from './CalendarSubscription'
import { VolunteerSupport } from './VolunteerSupport'
import VolunteerAvailability from './VolunteerAvailability'
import { VolunteerAccommodations } from './VolunteerAccommodations'
import { VolunteerIncidentReport } from './VolunteerIncidentReport'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Button, DatePicker, DateTimePicker, Field, LoadingBoundary, SegmentedControl } from '@ovelle/ui'
import {
  acceptInvitation, emailPreferences, formatVolunteerTime, ledGroupBookings, placementCalendarHref, placements, previewInvitation, shiftUpdates, submitVolunteerHours,
  previewGroupSignup, requestGroupChange, requestGroupMove, requestGroupSignup, takeVolunteerInvite, updateEmailPreference, VolunteerRequestError,
  type GroupChangeKind, type GroupSignup, type Invitation, type Placement, type ShiftUpdate, type VolunteerEmailPreference,
} from './volunteer-portal-client'
import { RecognitionPreference } from './RecognitionPreference'
import { browserAccount, type BrowserAccount } from './browser-account-client'
import { VolunteerPasskeyDialog, VolunteerPasswordDialog } from './VolunteerAccountSecurity'
import { volunteerSignInHref } from './volunteer-sign-in'
import './desktop-approval.css'
import './volunteer-portal.css'

const initialSignupLink = takeVolunteerInvite(window.location, window.history)
const minute = 60_000
const portalViews = [{ value: 'dashboard', label: 'Dashboard' }, { value: 'settings', label: 'Settings' }] as const
type PortalView = typeof portalViews[number]['value']
function durationLabel(minutes: number) {
  const wholeHours = Math.floor(minutes / 60)
  const remainder = minutes % 60
  return `${wholeHours}h${remainder ? ` ${remainder}m` : ''}`
}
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
    <h3>{shift.title}</h3>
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
  const [account, setAccount] = useState<BrowserAccount | null>()
  const csrf = account === null ? null : account?.csrf
  const [view, setView] = useState<PortalView>(() => new URLSearchParams(location.search).get('view') === 'settings' ? 'settings' : 'dashboard')
  const [security, setSecurity] = useState<'passkey' | 'password' | null>(null)
  const [skipPasskey, setSkipPasskey] = useState(view === 'settings')
  const title = useRef<HTMLHeadingElement>(null)
  function showView(next: PortalView) {
    if (next === view) return
    setView(next)
    if (next === 'settings') setSkipPasskey(true)
    window.history.replaceState(window.history.state, '', next === 'settings' ? '/volunteer?view=settings' : '/volunteer')
  }
  const [groupSignup, setGroupSignup] = useState<GroupSignup|null>(null)
  const groupChangeAttempts = useRef(new Map<string, { kind: GroupChangeKind; count: number; key: string }>())
  const [increase, setIncrease] = useState<{ booking: string; places: string } | null>(null)
  const [moveDraft, setMoveDraft] = useState<{ booking: string; date: string; role: string; key: string } | null>(null)
  const [changePending, setChangePending] = useState<string|null>(null)
  const [changeError, setChangeError] = useState('')
  const [invitation, setInvitation] = useState<Invitation|null>(null)
  const [rows, setRows] = useState<Placement[]|null>(null)
  const [scheduleTime, setScheduleTime] = useState(Date.now)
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
      setView('dashboard')
      setLoading(true); setJoining(false); setJoined(false); setError(''); setLinkError('')
      setInvitation(null); setGroupSignup(null)
    }
    window.addEventListener('hashchange', selectLink)
    return () => window.removeEventListener('hashchange', selectLink)
  }, [])
  const load = useCallback(async (skipInvitation: boolean) => {
    const sequence = ++refreshSequence.current
    let nextAccount: BrowserAccount | null | undefined
    try {
      nextAccount = await browserAccount()
      const csrf = nextAccount?.csrf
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
      setScheduleTime(Date.now())
      setAccount(nextAccount); setRows(placementsResult?.placements ?? null); setUpdates(updatesResult?.updates ?? null)
      setGroups(groupResult)
      setEmail(emailResult)
      setInvitation(preview); setLinkError(warning)
    } catch {
      if (sequence !== refreshSequence.current) return
      // An account change can occur in another tab while shifts are refreshing.
      setAccount(nextAccount); setRows(null); setUpdates([]); setInvitation(null); setLinkError('')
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
  const isUpcoming = (shift: Placement) => shift.assignmentStatus === 'confirmed' &&
    shift.checkedOutAt === null && shift.hoursState === null && shift.endsAt > scheduleTime
  const upcoming = rows
    ? rows.filter(isUpcoming).sort((left, right) => left.startsAt - right.startsAt)
    : loading ? [sampleLayout] : []
  const past = (rows ?? []).filter(shift => !isUpcoming(shift)).sort((left, right) => right.startsAt - left.startsAt)
  const approvedMinutes = (rows ?? []).reduce((total, row) => total + (row.hoursState === 'approved' ? row.approvedMinutes ?? 0 : 0), 0)
  const showPasskey = account && (security === 'passkey' ||
    (!security && !skipPasskey && !loading && !signupLink && view === 'dashboard' && account.assurance === 'authenticated'))

  function closePasskey() {
    setSkipPasskey(true)
    setSecurity(null)
    if (!security) requestAnimationFrame(() => title.current?.focus({ preventScroll: true }))
  }

  function renderShift(row: Placement) {
    return <section key={row.id} aria-label={row.title} className="volunteer-shift-row">
      <ShiftDetails shift={row}/>
      {row.assignmentStatus === 'canceled' ? <p>Canceled</p> : row.hoursState ? <p>{status[row.hoursState]}{row.approvedMinutes === null ? '' : ` · ${row.approvedMinutes} minutes`}</p>
        : row.checkedInAt !== null && row.checkedOutAt !== null && csrf
          ? <VolunteerHoursForm csrf={csrf} placement={row} onSubmitted={() => void check()}/>
          : <p>{row.endsAt > scheduleTime ? 'Confirmed' : 'Confirmed. Submit hours after your coordinator records check-out.'}</p>}
      <a href={placementCalendarHref(row.id)} download="ovelle-shift.ics">
        {row.assignmentStatus === 'canceled' ? 'Download calendar cancellation' : 'Download calendar event'}
      </a>
    </section>
  }

  return <main className="volunteer-portal">
    <header className="volunteer-portal-bar">
      <div className="volunteer-portal-width">
        <a className="desktop-approval-brand" href="/" aria-label="Ovelle home">ovelle</a>
        <a href="/volunteer/opportunities">Find a volunteer opportunity</a>
      </div>
    </header>
    <div className="volunteer-portal-width volunteer-portal-content">
      <div className="volunteer-portal-heading">
        <div>
          <h1 ref={title} tabIndex={-1}>{view === 'settings' && account ? 'Volunteer settings' : 'Volunteer dashboard'}</h1>
          <p>{view === 'settings' && account ? 'Manage account security and volunteering preferences.' : 'See your shifts, service hours and updates.'}</p>
        </div>
        {(csrf || error) && view === 'dashboard' && <Button variant="secondary" disabled={loading || joining || emailPending} onClick={() => void check()}>Refresh shifts</Button>}
      </div>
      {account && <SegmentedControl label="Volunteer portal view" options={portalViews} value={view}
        onValueChange={next => showView(next === 'settings' ? 'settings' : 'dashboard')}/>}
      {csrf === null && <section className="volunteer-panel volunteer-sign-in">
        <h2>Sign in to see your shifts</h2>
        <p>{groupToken ? 'Sign in with a verified account, then return here to check sign-in.'
          : signupLink ? 'Use the email your coordinator invited, then return here to check sign-in.'
            : 'Sign in to see your schedule, track hours and manage your preferences.'}</p>
        <p><a href={volunteerSignInHref} target={signupLink ? '_blank' : undefined} rel={signupLink ? 'noopener noreferrer' : undefined}>Sign in</a>{' or '}
          <a href={volunteerSignInHref + '&intent=sign-up'} target={signupLink ? '_blank' : undefined} rel={signupLink ? 'noopener noreferrer' : undefined}>Create an account</a></p>
        {signupLink && <Button disabled={loading} onClick={() => void check()}>Check sign-in</Button>}
      </section>}
      {error && <p role="alert">{error}</p>}
      {linkError && <p role="alert">{linkError}</p>}
      {(csrf || csrf === undefined && loading) && <LoadingBoundary loading={loading} label="Loading your shifts">
        <div className="volunteer-view" hidden={view !== 'dashboard'}>
          {(invitation || groupSignup || joined) && <div className="volunteer-requests">
            {joined && <p role="status">Shift confirmed.</p>}
            {invitation && !invitation.accepted && <section className="volunteer-panel" aria-label="Shift invitation">
              <h2>{invitation.replacement ? 'Replacement offer' : 'Shift invitation'}</h2>
              <ShiftDetails shift={invitation}/>
              {invitation.offerDeadline !== undefined && <p>Accept by {formatVolunteerTime(invitation.offerDeadline, invitation.timeZone)}.</p>}
              <Button disabled={joining || emailPending} onClick={() => void join()}>{joining ? 'Confirming…' : invitation.replacement ? 'Accept replacement offer' : 'Confirm shift'}</Button>
            </section>}
            {groupSignup && <section className="volunteer-panel" aria-label="Group signup">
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
          </div>}
          <dl className="volunteer-summary">
            <div><dt>Upcoming shifts</dt><dd>{rows ? upcoming.length : '—'}</dd></div>
            <div><dt>Approved hours</dt><dd>{rows ? durationLabel(approvedMinutes) : '—'}</dd></div>
            <div><dt>Submissions under review</dt><dd>{rows ? rows.filter(row => row.hoursState === 'pending' || row.hoursState === 'clarification').length : '—'}</dd></div>
          </dl>
          <div className="volunteer-dashboard-grid">
            <div className="volunteer-column">
              <section className="volunteer-panel" aria-labelledby="upcoming-shifts">
                <h2 id="upcoming-shifts">Upcoming shifts</h2>
                {upcoming.length ? upcoming.map(renderShift) : <p className="volunteer-empty">{rows
                  ? 'No upcoming shifts. Browse opportunities or use an invitation from your coordinator.'
                  : 'Shift information is unavailable.'}</p>}
              </section>
              {past.length > 0 && <section className="volunteer-panel" aria-labelledby="shift-history">
                <h2 id="shift-history">Shift history</h2>
                {past.map(renderShift)}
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
            </div>
            {csrf && <aside className="volunteer-column" aria-label="Activity and support">
              {updates === null && <p role="status">Shift updates could not load. Refresh your shifts to try again.</p>}
              {updates && updates.length > 0 && <section aria-labelledby="shift-updates" className="desktop-approval-account">
                <h2 id="shift-updates">Shift updates</h2>
                <ul>
                  {updates.map(update => <li key={`${update.placementId}:${update.sequence}`}>
                    <strong>{updateLabel[update.kind]}</strong>{' · '}{update.title}{' · '}
                    <time dateTime={new Date(update.occurredAt).toISOString()}>{updateTime.format(update.occurredAt)}</time>
                  </li>)}
                </ul>
              </section>}
              {updates?.length === 0 && <section className="volunteer-panel" aria-labelledby="shift-updates">
                <h2 id="shift-updates">Shift updates</h2><p>No recent shift updates.</p>
              </section>}
              <VolunteerSupport key={'support:' + csrf} csrf={csrf}/>
              <VolunteerIncidentReport key={'incident:' + csrf} csrf={csrf}/>
            </aside>}
          </div>
        </div>
        {csrf && account && <div className="volunteer-settings volunteer-view" hidden={view !== 'settings'}>
          <section className="volunteer-panel volunteer-security-settings" aria-labelledby="volunteer-security">
            <h2 id="volunteer-security">Account security</h2>
            <p>{account.email}</p>
            <div className="volunteer-setting-row">
              <div><h3>Passkeys</h3><p>{account.assurance === 'passkey' ? 'Verified for this session.' : 'Verify or add a passkey.'}</p></div>
              <Button variant="secondary" onClick={() => setSecurity('passkey')}>Manage passkeys</Button>
            </div>
            <div className="volunteer-setting-row">
              <div><h3>Password</h3><p>Request a reset link for your Ovelle password.</p></div>
              <Button variant="secondary" onClick={() => setSecurity('password')}>Change password</Button>
            </div>
          </section>
          <div className="volunteer-settings-grid">
            <div className="volunteer-column">
              <VolunteerAvailability key={'availability:' + csrf} csrf={csrf}/>
              <VolunteerAccommodations key={'adjustments:' + csrf} csrf={csrf}/>
              <CalendarSubscription key={'calendar:' + csrf} csrf={csrf}/>
              {rows && <VolunteerCalendarInvitations key={'calendar-invitations:' + csrf} csrf={csrf} placements={rows}/>}
            </div>
            <div className="volunteer-column">
              <section aria-labelledby="volunteer-email" className="desktop-approval-account">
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
              </section>
              <RecognitionPreference key={'recognition:' + csrf} csrf={csrf}/>
            </div>
          </div>
        </div>}
      </LoadingBoundary>}
    </div>
    {showPasskey && <VolunteerPasskeyDialog account={account} onClose={closePasskey} onVerified={next => {
      setAccount(next)
      closePasskey()
      void check()
    }}/>}
    {account && security === 'password' && <VolunteerPasswordDialog email={account.email} onClose={() => setSecurity(null)}/>}
  </main>
}
