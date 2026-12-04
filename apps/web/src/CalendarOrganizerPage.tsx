import { useEffect, useState } from 'react'
import { Button, LoadingBoundary, Select } from '@ovelle/ui'
import { browserAccountCsrf } from './browser-account-client'
import {
  calendarOrganizerSettingsPath, calendarPasskeyPath, calendarSelectionReturn, calendarSettingsOrganization, CalendarOrganizerRequestError, changeOrganizerDelivery,
  organizerCalendars, organizerDirectory, organizerStatus, selectOrganizerCalendar, startOrganizerAuthorization,
  type CalendarProvider, type OrganizerCalendar, type OrganizerDirectory, type OrganizerStatus,
} from './calendar-organizer-client'
import './desktop-approval.css'

const providerLabels = { google: 'Google Calendar', microsoft: 'Microsoft Calendar' }
const statusLabels: Record<OrganizerStatus['state'], string> = {
  unconfigured: 'Choose an organizer calendar to get started.',
  inactive: 'Your calendar is connected. Automatic invitations are off.',
  active: 'Automatic invitations are on.',
  draining: 'New invitations are off. Ovelle is withdrawing future invitations from the connected calendar.',
  drained: 'Future invitations have been withdrawn. Automatic invitations are off.',
  authorization_lost: 'Ovelle lost access to the organizer calendar. Connect a calendar again after outstanding work is resolved.',
}

type Ready = { directory: OrganizerDirectory; csrf: string }
type Landing = { kind: 'loading' | 'signed-out' | 'unavailable' | 'error' } | ({ kind: 'ready' } & Ready)

async function loadLanding(): Promise<Landing> {
  const csrf = await browserAccountCsrf()
  if (!csrf) return { kind: 'signed-out' }
  const directory = await organizerDirectory()
  return directory?.organizations.length ? { kind: 'ready', directory, csrf } : { kind: 'unavailable' }
}

function organizerError(error: unknown, fallback: string) {
  if (error instanceof CalendarOrganizerRequestError) {
    if (error.status === 401) return 'Your sign-in or calendar authorization has ended. Sign in or connect your calendar again.'
    if (error.status === 403 || error.status === 404) return 'Calendar settings are unavailable. Verify your passkey again if your session is still active.'
    if (error.status === 409) return 'The calendar settings changed. Refresh the status before trying again.'
  }
  return fallback
}

function OrganizationCalendarControls({ organization, providers, csrf, returningProvider }: {
  organization: string; providers: CalendarProvider[]; csrf: string; returningProvider?: CalendarProvider
}) {
  const [status, setStatus] = useState<OrganizerStatus | null>(null)
  const [choices, setChoices] = useState<{ provider: CalendarProvider; calendars: OrganizerCalendar[] } | null>(null)
  const [selected, setSelected] = useState('')
  const [checking, setChecking] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [revision, refresh] = useState(0)

  useEffect(() => {
    let current = true
    setChecking(true); setError('')
    async function load() {
      try {
        const value = await organizerStatus(organization)
        if (!current) return
        setStatus(value)
        if (returningProvider && revision === 0) {
          window.history.replaceState(window.history.state, '', calendarOrganizerSettingsPath)
          const calendars = await organizerCalendars(organization, returningProvider, csrf)
          if (!current) return
          setChoices({ provider: returningProvider, calendars })
          setSelected(calendars.find(x => x.primary)?.id ?? calendars[0]?.id ?? '')
        }
      } catch (failure) {
        if (current) setError(organizerError(failure, returningProvider ? 'Calendar choices could not be loaded. Connect your calendar again to retry.' : 'Calendar delivery status could not be loaded.'))
      } finally { if (current) setChecking(false) }
    }
    void load()
    return () => { current = false }
  }, [organization, csrf, returningProvider, revision])

  async function connect(provider: CalendarProvider) {
    if (busy) return
    setBusy(true); setError(''); setFeedback('')
    try { window.location.assign(await startOrganizerAuthorization(organization, provider, csrf, window.location.origin)) }
    catch (failure) { setError(organizerError(failure, 'Could not start calendar authorization. Try again.')); setBusy(false) }
  }

  async function saveCalendar() {
    if (busy || !choices || !choices.calendars.some(calendar => calendar.id === selected)) return
    setBusy(true); setError(''); setFeedback('')
    try {
      await selectOrganizerCalendar(organization, choices.provider, csrf, selected)
      setChoices(null); setSelected(''); setFeedback('Organizer calendar connected. Automatic invitations are still off.')
      refresh(value => value + 1)
    } catch (failure) { setError(organizerError(failure, 'Could not save the organizer calendar.')) }
    finally { setBusy(false) }
  }

  async function changeDelivery(enabled: boolean) {
    if (busy) return
    setBusy(true); setError(''); setFeedback('')
    try {
      await changeOrganizerDelivery(organization, csrf, enabled)
      setFeedback(enabled ? 'Automatic invitations enabled.' : 'New invitations stopped. Ovelle will withdraw outstanding future invitations.')
      refresh(value => value + 1)
    } catch (failure) { setError(organizerError(failure, 'Could not change automatic invitations.')) }
    finally { setBusy(false) }
  }

  const allowConnect = status && status.state !== 'active' && !status.outstanding
  const allowEnable = status && (status.state === 'inactive' || status.state === 'drained') && !status.outstanding
  return <LoadingBoundary loading={checking} label="Loading calendar delivery">
    <section className="desktop-approval-account" aria-labelledby="calendar-delivery">
      <h2 id="calendar-delivery">Automatic invitations</h2>
      <p>Ovelle sends calendar invitations only to volunteers who opt in. Record attendance from the roster.</p>
      {status && <p>{statusLabels[status.state]}</p>}
      {choices ? <>
        <h3>Choose a calendar from {providerLabels[choices.provider]}</h3>
        {choices.calendars.length ? <>
          <Select label="Organizer calendar" value={selected} disabled={checking || busy} onValueChange={setSelected}
            options={choices.calendars.map(calendar => ({ value: calendar.id, label: calendar.primary ? `${calendar.name} (primary)` : calendar.name }))}/>
          <Button disabled={checking || busy || !selected} onClick={() => void saveCalendar()}>Save organizer calendar</Button>
        </> : <p>This account has no eligible organizer calendars.</p>}
        <Button variant="quiet" disabled={busy} onClick={() => { setChoices(null); setSelected('') }}>Cancel calendar selection</Button>
      </> : <div className="desktop-approval-actions">
        {allowConnect && providers.map(provider => <Button key={provider} variant="secondary" disabled={checking || busy}
          onClick={() => void connect(provider)}>Connect {providerLabels[provider]}</Button>)}
        {allowEnable && <Button disabled={checking || busy} onClick={() => void changeDelivery(true)}>Enable automatic invitations</Button>}
        {status?.state === 'active' && <Button variant="secondary" disabled={checking || busy} onClick={() => void changeDelivery(false)}>Turn off automatic invitations</Button>}
      </div>}
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="desktop-approval-actions">
        <Button variant="quiet" disabled={checking || busy} onClick={() => refresh(value => value + 1)}>Refresh status</Button>
        {error && <a href={calendarPasskeyPath(organization)}>Verify your passkey</a>}
      </div>
    </section>
  </LoadingBoundary>
}

function CalendarOrganizerSettings({ directory, csrf }: Ready) {
  const [returning] = useState(() => calendarSelectionReturn(window.location.search))
  const selectedReturn = returning && directory.organizations.some(org => org.id === returning.organization) && directory.providers.includes(returning.provider)
  const [organization, selectOrganization] = useState(() => {
    const requested = calendarSettingsOrganization(window.location.search)
    return directory.organizations.find(org => org.id === requested)?.id ?? directory.organizations[0].id
  })
  const [returningProvider, setReturningProvider] = useState(() => selectedReturn ? returning.provider : undefined)
  if (!directory.verified) return <section className="desktop-approval-account">
    <h2>Verify your passkey</h2><p>Verify your passkey before changing organizer calendars or automatic invitations.</p>
    <p><a href={calendarPasskeyPath(organization)}>Open account security</a></p>
  </section>
  return <>
    {directory.organizations.length > 1 ? <Select label="Organization" value={organization}
      options={directory.organizations.map(org => ({ value: org.id, label: org.name }))}
      onValueChange={id => { selectOrganization(id); setReturningProvider(undefined) }}/>
      : <p>{directory.organizations[0].name}</p>}
    <OrganizationCalendarControls key={organization} organization={organization} providers={directory.providers} csrf={csrf} returningProvider={returningProvider}/>
  </>
}

export default function CalendarOrganizerPage() {
  const [landing, setLanding] = useState<Landing>({ kind: 'loading' })
  useEffect(() => {
    let active = true
    void loadLanding().then(
      value => { if (active) setLanding(value) },
      () => { if (active) setLanding({ kind: 'error' }) },
    )
    return () => { active = false }
  }, [])
  return <main className="desktop-approval signin-page calendar-settings-page"><div className="desktop-approval-brand">ovelle</div>
    <section className="desktop-approval-card"><p><a href="/account">Back to your account</a></p><h1>Calendar settings</h1>
      <LoadingBoundary loading={landing.kind === 'loading'} label="Checking calendar settings">
        {landing.kind === 'signed-out' && <p><a href="/account/sign-in?return=account">Sign in</a> to manage your organization’s calendar.</p>}
        {landing.kind === 'unavailable' && <p>Calendar organizer setup is unavailable for this account.</p>}
        {landing.kind === 'error' && <p role="alert">Calendar settings could not be loaded. Refresh this page to try again.</p>}
        {landing.kind === 'ready' && <CalendarOrganizerSettings directory={landing.directory} csrf={landing.csrf}/>}
      </LoadingBoundary>
    </section>
  </main>
}
