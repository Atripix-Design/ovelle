import { useEffect, useState } from 'react'
import { Button } from '@ovelle/ui'
import { approvalWindowIntent } from '../../shared/desktop-approval'
import { calendarSettingsFor, calendarSettingsOrganization, organizerDirectory } from './calendar-organizer-client'
import { browserAccount, type BrowserAccount } from './browser-account-client'
import { completeBrowserPasskey } from './browser-passkey'
import { takeVolunteerSignIn } from './volunteer-sign-in'
import './desktop-approval.css'

type View = { kind: 'loading' | 'unavailable' } | ({ kind: 'ready' } & BrowserAccount)
export default function AccountLanding() {
  const embedded = approvalWindowIntent(window.location.search) !== null
  const purpose = new URLSearchParams(window.location.search).get('purpose')
  const staffPurpose = purpose === 'staff', calendarPurpose = purpose === 'calendar'
  const [calendarSettingsHref, setCalendarSettingsHref] = useState<string | null>(null)
  const [view, setView] = useState<View>({ kind: 'loading' }), [busy, setBusy] = useState(false), [error, setError] = useState('')
  useEffect(() => {
    let active = true
    browserAccount().then(value => {
      if (!active) return
      if (value && !embedded && !purpose && takeVolunteerSignIn()) {
        window.location.replace('/volunteer')
        return
      }
      setView(value ? { kind: 'ready', ...value } : { kind: 'unavailable' })
    }).catch(() => { if (active) setView({ kind: 'unavailable' }) })
    return () => { active = false }
  }, [embedded, purpose])
  useEffect(() => {
    if (embedded || staffPurpose || view.kind !== 'ready') return
    let active = true
    void organizerDirectory().then(value => {
      if (!active || !value?.organizations.length) return
      const requested = calendarPurpose ? calendarSettingsOrganization(window.location.search) : null
      setCalendarSettingsHref(calendarSettingsFor(value.organizations.find(org => org.id === requested)?.id ?? null))
    }, () => { /* Calendar settings may be disabled independently of the account. */ })
    return () => { active = false }
  }, [calendarPurpose, embedded, staffPurpose, view.kind])
  const ceremony = async (kind: 'register' | 'step-up') => {
    if (view.kind !== 'ready' || busy) return
    setBusy(true); setError('')
    try {
      await completeBrowserPasskey(view.csrf, kind)
      const next = await browserAccount()
      if (!next) throw new Error('unavailable')
      setView({ kind: 'ready', ...next })
    } catch { setError('Passkey verification could not be completed. Check your device and try again, or sign in again.') }
    finally { setBusy(false) }
  }
  const signOut = async () => {
    if (view.kind !== 'ready' || busy) return
    setBusy(true); setError('')
    try {
      const response = await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', headers: { 'X-CSRF-Token': view.csrf } })
      if (response.status !== 204) throw new Error('unavailable')
      window.location.assign('/account/sign-in')
    } catch { setError('Browser sign-out could not be confirmed. Check your connection and try again.'); setBusy(false) }
  }
  return <main className="desktop-approval signin-page" data-account-window={embedded || undefined}><div className="desktop-approval-brand">ovelle</div><section className="desktop-approval-card"><h1>Ovelle account</h1>{embedded && <p><a href={'/desktop/authorize' + window.location.search}>Back to device approval</a></p>}{view.kind === 'loading' && <p role="status">Checking your account…</p>}{view.kind === 'unavailable' && <p role="alert">Your account session is unavailable. <a href="/account/sign-in">Sign in again</a>.</p>}{view.kind === 'ready' && <><p>You are signed in as <strong>{view.name}</strong> ({view.email}).</p>{view.assurance === 'passkey' ? <><p role="status">{calendarPurpose ? 'Passkey verified. Return to calendar settings.' : staffPurpose ? 'Passkey verified. Return to your invitation tab and select Check verification.' : 'Passkey verified. Return to your device approval tab and select Check sign-in, then approve your device.'}</p><Button variant="secondary" disabled={busy} onClick={() => void ceremony('step-up')}>Verify passkey again</Button></> : <><p>{calendarPurpose ? 'Managing calendar invitations requires a verified passkey.' : staffPurpose ? 'This staff access requires passkey verification.' : 'Creating an organization requires a verified passkey.'} Set up your first passkey or verify one you already use.</p><div className="desktop-approval-actions"><Button disabled={busy} onClick={() => void ceremony('register')}>Set up first passkey</Button><Button variant="secondary" disabled={busy} onClick={() => void ceremony('step-up')}>Use existing passkey</Button></div><p>{calendarPurpose ? 'After verification, return to calendar settings.' : staffPurpose ? 'After verification, return to your invitation tab and select Check verification.' : 'After verification, return to your device approval tab and select Check sign-in.'}</p></>}{!embedded && !staffPurpose && <p><a href="/volunteer">My volunteer shifts</a></p>}{calendarSettingsHref && !embedded && !staffPurpose && <p><a href={calendarSettingsHref}>Manage calendar invitations</a></p>}<p>Browser sign-out does not sign out an already connected desktop session.</p><Button variant="secondary" disabled={busy} onClick={() => void signOut()}>Sign out of browser</Button>{error && <p role="alert">{error}</p>}</>}</section></main>
}
