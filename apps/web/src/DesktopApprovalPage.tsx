import { useEffect, useState } from 'react'
import { Button } from '@ovelle/ui'
import { approvalWindowIntent, prepareDesktopApproval, type ApprovalStatus } from '../../shared/desktop-approval'
import { AccountSignInForm, ProviderMark } from './AccountSignInPage'
import './desktop-approval.css'

// Initialize once outside React: Strict Mode can mount twice, but the fragment is
// erased immediately and the one-use handoff must survive that second mount.
const windowIntent = approvalWindowIntent(window.location.search)
const embedded = windowIntent !== null
const initialIntent = windowIntent === 'create' ? 'sign-up' : 'sign-in'
let controller: ReturnType<typeof prepareDesktopApproval> | null = null
if (window.location.pathname === '/desktop/authorize') {
  try {
    let storage: Storage | undefined
    try { storage = window.sessionStorage } catch { /* prepare still removes the fragment. */ }
    controller = prepareDesktopApproval({
      currentUrl: window.location.href,
      clearFragment: url => window.history.replaceState(null, '', url),
      navigateToCallback: url => window.location.assign(url),
      storage,
    })
  } catch { /* Render a closed failure state without revealing the handoff. */ }
}

type View = ApprovalStatus | { kind: 'loading' | 'error' | 'cancelled' | 'sending' }

export default function DesktopApprovalPage() {
  const [view, setView] = useState<View>({ kind: controller ? 'loading' : 'error' })
  const [busy, setBusy] = useState(false)
  const [intent, setIntent] = useState(initialIntent)
  const [verifyingEmail, setVerifyingEmail] = useState(false)
  const emailStep = view.kind === 'signInRequired' && verifyingEmail
  useEffect(() => {
    let active = true
    if (controller) controller.load().then(value => { if (active) setView(value) }).catch(() => { if (active) setView({ kind: 'error' }) })
    return () => { active = false }
  }, [])
  const retrySession = async () => {
    if (!controller) return
    setBusy(true)
    try { setView(await controller.load()) } catch { setView({ kind: 'error' }) } finally { setBusy(false) }
  }
  useEffect(() => {
    if (view.kind !== 'signInRequired' || typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel('ovelle-password-complete')
    channel.onmessage = () => { void retrySession() }
    return () => channel.close()
  }, [view.kind])
  const approve = async () => {
    if (!controller || busy) return
    setBusy(true); setView({ kind: 'sending' })
    try { await controller.approve() } catch { setView({ kind: 'error' }); setBusy(false) }
  }
  const cancel = () => {
    controller?.cancel()
    setView({ kind: 'cancelled' })
    if (embedded) window.open('/desktop/cancel', '_blank', 'noopener')
  }
  const openAccountSecurity = () => {
    controller?.persist()
    window.location.assign('/account' + window.location.search)
  }
  return <main className="desktop-approval signin-page" data-ovelle-theme="light" data-account-window={embedded || undefined} data-email-step={emailStep || undefined} data-approval-ready={view.kind === 'ready' || undefined}>
    <div className="desktop-approval-brand">ovelle</div>
    <section className="desktop-approval-card" aria-labelledby="approval-title">
      <h1 id="approval-title">{emailStep ? 'Check your email' : view.kind === 'signInRequired' ? intent === 'sign-up' ? 'Create your Ovelle account' : 'Sign in to Ovelle' : 'Connect Ovelle on this device'}</h1>
      {view.kind === 'loading' && <p role="status">Checking your account…</p>}
      {view.kind === 'signInRequired' && <>{!emailStep && <p>{intent === 'sign-in' ? 'Sign in' : 'Create an account'} to connect to the Ovelle app on this device. You’ll review this request before connecting.</p>}<AccountSignInForm embedded={embedded} initialIntent={initialIntent} beforeRedirect={() => controller?.persist()} onIntentChange={setIntent} onEmailStepChange={setVerifyingEmail} onAuthenticated={() => void retrySession()}/>
        {embedded && !emailStep && <div className="desktop-approval-actions"><Button variant="secondary" aria-label="Continue with Google or Microsoft in your browser" onClick={() => window.open('/desktop/provider-browser', '_blank', 'noopener')}><span className="signin-provider-bridge"><span>Continue with</span><ProviderMark provider="google"/><span>or</span><ProviderMark provider="microsoft"/></span></Button></div>}
        <div className="desktop-approval-actions"><button className="signin-mode signin-cancel" type="button" disabled={busy} onClick={cancel}>Cancel</button></div></>}
      {view.kind === 'ready' && <>
        <p className="approval-intro">Only approve this request if you started sign-in from the Ovelle app on this device.</p>
        <div className="desktop-approval-account"><span>Signed in as</span><strong>{view.account.displayName}</strong><span>{view.account.email}</span></div>
        <p className="approval-access">The app will receive access as this account.</p>
        <div className="approval-security"><p>Creating an organization requires passkey verification first.</p><p>{embedded ? <button type="button" className="signin-mode" onClick={openAccountSecurity}>Open account security</button>
          : <a href="/account" target="_blank" rel="noopener noreferrer">Open account security in a new tab</a>}, then check sign-in again.</p></div>
        <div className="desktop-approval-actions approval-ready-actions"><Button disabled={busy} onClick={approve}>Approve device</Button><Button variant="secondary" disabled={busy} onClick={retrySession}>Check sign-in again</Button><button className="signin-mode signin-cancel" type="button" disabled={busy} onClick={cancel}>Cancel</button></div>
      </>}
      {view.kind === 'sending' && <p role="status">Connecting to the app…</p>}
      {view.kind === 'error' && <><p role="alert">This request is unavailable or could not be confirmed. Start sign-in again from the Ovelle app.</p><p>Do not approve an unexpected request.</p></>}
      {view.kind === 'cancelled' && <p role="status">Request cancelled. You can close this page.</p>}
    </section>
  </main>
}
