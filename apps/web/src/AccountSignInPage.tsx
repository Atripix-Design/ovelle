import { useEffect, useRef, useState } from 'react'
import { Button, Field } from '@ovelle/ui'
import { PasswordSignIn } from './PasswordSignIn'
import './desktop-approval.css'

type WidgetOptions = { sitekey: string; action: string; appearance: 'interaction-only' | 'always'; size: 'compact' | 'normal'; callback: (token: string) => void; 'expired-callback': () => void; 'error-callback': () => void }
type WidgetApi = { render: (element: HTMLElement, options: WidgetOptions) => string; remove: (id: string) => void; reset: (id: string) => void }
declare global { interface Window { turnstile?: WidgetApi } }
type Prelogin = { csrfToken: string; siteKey: string; passwordEnabled: boolean }
const secretPattern = /^[A-Za-z0-9_-]{43}$/
const widgetScript = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

async function prelogin(): Promise<Prelogin> {
  const response = await fetch('/api/v1/auth/prelogin', { credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' })
  if (!response.ok) throw new Error('unavailable')
  const data: unknown = await response.json()
  if (!data || typeof data !== 'object') throw new Error('unavailable')
  const { csrfToken, siteKey } = data as Record<string, unknown>
  if (typeof csrfToken !== 'string' || !secretPattern.test(csrfToken) || typeof siteKey !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(siteKey)) throw new Error('unavailable')
  return { csrfToken, siteKey, passwordEnabled: (data as Record<string, unknown>).passwordEnabled === true }
}
// Strict Mode mounts twice. A single request keeps the CSRF value paired with
// the cookie even when the browser has no prelogin cookie yet.
let initial: Promise<Prelogin> | null = null
function initialPrelogin() { return initial ??= prelogin() }

function validProviderUrl(provider: 'google' | 'microsoft' | 'saml', value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    if (provider === 'saml') return url.protocol === 'https:' && !url.username && !url.password && !url.hash
    const expected = provider === 'google' ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
    return !url.username && !url.password && !url.hash && url.origin + url.pathname === expected
  } catch { return false }
}

export function ProviderMark({ provider }: { provider: 'google' | 'microsoft' }) {
  if (provider === 'microsoft') return <svg aria-hidden="true" viewBox="0 0 24 24"><path fill="#f35325" d="M0 0h11v11H0z"/><path fill="#81bc06" d="M13 0h11v11H13z"/><path fill="#05a6f0" d="M0 13h11v11H0z"/><path fill="#ffba08" d="M13 13h11v11H13z"/></svg>
  return <svg aria-hidden="true" viewBox="0 0 48 48"><path fill="#ea4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.91 2.38 30.53 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.73 9.5 24 9.5z"/><path fill="#4285f4" d="M46.98 24.55c0-1.57-.15-3.09-.4-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#fbbc05" d="M10.53 28.59A14.4 14.4 0 0 1 9.75 24c0-1.59.27-3.14.78-4.59l-7.98-6.19A23.9 23.9 0 0 0 0 24c0 3.87.93 7.53 2.55 10.78l7.98-6.19z"/><path fill="#34a853" d="M24 48c6.48 0 11.92-2.13 15.89-5.8l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.27 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
}

export function AccountSignInForm({ beforeRedirect, onIntentChange, onAuthenticated, embedded = false, initialIntent = 'sign-in', onEmailStepChange }: {
  beforeRedirect?: () => void; onIntentChange?: (intent: 'sign-in' | 'sign-up') => void; onAuthenticated?: () => void
  embedded?: boolean; initialIntent?: 'sign-in' | 'sign-up'; onEmailStepChange?: (verifying: boolean) => void
}) {
  const [config, setConfig] = useState<Prelogin | null>(null), [token, setToken] = useState('')
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<'social' | 'saml'>('social'), [workEmail, setWorkEmail] = useState('')
  const [intent, setIntent] = useState(initialIntent)
  const [verifyingEmail, setVerifyingEmail] = useState(false)
  const emailStepChanged = (verifying: boolean) => { setVerifyingEmail(verifying); onEmailStepChange?.(verifying) }
  const target = useRef<HTMLDivElement>(null), widget = useRef<string | null>(null)
  useEffect(() => {
    let active = true
    initialPrelogin().then(value => { if (active) setConfig(value) }).catch(() => { if (active) setError('Sign-in is currently unavailable. Please try again later.') })
    return () => { active = false }
  }, [])
  useEffect(() => {
    let active = true
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      // A provider redirect consumes the challenge. Back-forward cache restores
      // the old React state, so obtain a fresh cookie, CSRF token and widget.
      setBusy(false); setToken(''); setError(''); setConfig(null)
      initial = prelogin()
      void initial.then(value => { if (active) setConfig(value) })
        .catch(() => { if (active) setError('Sign-in is currently unavailable. Please try again later.') })
    }
    window.addEventListener('pageshow', restore)
    return () => { active = false; window.removeEventListener('pageshow', restore) }
  }, [])
  useEffect(() => {
    if (!config || embedded) return
    let active = true
    const render = () => {
      if (!active || !target.current || !window.turnstile || widget.current) return
      widget.current = window.turnstile.render(target.current, { sitekey: config.siteKey, appearance: 'always', size: 'normal', action: mode === 'saml' ? 'saml_login' : 'oidc_login', callback: value => { if (active) { setToken(value); setError(previous => previous === 'Verification is unavailable. Please try again later.' ? '' : previous) } }, 'expired-callback': () => { if (active) setToken('') }, 'error-callback': () => { if (active) { setToken(''); setError('Verification is unavailable. Please try again later.') } } })
    }
    let script = document.querySelector<HTMLScriptElement>('script[data-ovelle-turnstile]')
    if (!script) { script = document.createElement('script'); script.src = widgetScript; script.async = true; script.dataset.ovelleTurnstile = 'true'; document.head.append(script) }
    script.addEventListener('load', render)
    const failed = () => { if (active) setError('Verification could not load. Please try again later.') }
    script.addEventListener('error', failed)
    if (window.turnstile) render()
    return () => { active = false; script.removeEventListener('load', render); script.removeEventListener('error', failed); if (widget.current && window.turnstile) window.turnstile.remove(widget.current); widget.current = null }
  }, [config, mode, embedded])
  const start = async (provider: 'google' | 'microsoft' | 'saml') => {
    if (!config || !token || busy) return
    if (provider === 'saml' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(workEmail.trim())) return
    setBusy(true); setError('')
    const used = token; setToken('')
    try {
      const endpoint = provider === 'saml' ? '/api/v1/auth/saml/start' : `/api/v1/auth/oidc/${provider}/start`
      const response = await fetch(endpoint, { method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': config.csrfToken }, body: JSON.stringify(provider === 'saml' ? { email: workEmail.trim(), turnstileToken: used } : { turnstileToken: used }) })
      if (!response.ok) throw new Error('unavailable')
      const data: unknown = await response.json()
      const url = data && typeof data === 'object' ? (data as Record<string, unknown>).authorizationUrl : null
      if (!validProviderUrl(provider, url)) throw new Error('unavailable')
      beforeRedirect?.()
      window.location.assign(url)
    } catch {
      setError(provider === 'saml' ? 'We could not start organization sign-in. Check your work email, contact your administrator, or go back to use Google or Microsoft.' : 'Sign-in could not be started. Complete verification and try again.')
      try { const next = await prelogin(); initial = Promise.resolve(next); setConfig(next) } catch { setConfig(null); setError('Sign-in is currently unavailable. Please try again later.') }
      if (widget.current && window.turnstile) window.turnstile.reset(widget.current)
      setBusy(false)
    }
  }
  const switchMode = (next: 'social' | 'saml') => { setToken(''); setError(''); setMode(next) }
  const refreshPrelogin = async () => { const next = await prelogin(); initial = Promise.resolve(next); setConfig(next) }
  const changeIntent = () => { const next = intent === 'sign-in' ? 'sign-up' : 'sign-in'; setIntent(next); onIntentChange?.(next) }
  return <>{error && <p role="alert">{error}</p>}{mode === 'saml' && <Field wrapperClassName="signin-sso-field" label="Work email" type="email" hint="Use the email address provided by your organization." autoComplete="email" maxLength={254} value={workEmail} onChange={event => setWorkEmail(event.target.value)} disabled={busy}/>}{!config && !error && <p role="status">Preparing sign-in…</p>}{!embedded && (mode === 'social' ? <div className="signin-providers">{(['google', 'microsoft'] as const).map(provider => <Button key={provider} className="signin-provider" variant="secondary" tone="neutral" disabled={!config || !token || busy} onClick={() => void start(provider)}><span className="signin-provider-content"><ProviderMark provider={provider}/><span>Continue with {provider === 'google' ? 'Google' : 'Microsoft'}</span></span></Button>)}</div> : <div className="signin-providers"><Button className="signin-provider" disabled={!config || !token || busy || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(workEmail.trim())} onClick={() => void start('saml')}>Continue with SSO</Button></div>)}{!embedded && <><div className="signin-verification" ref={target} hidden={!!token} aria-label="Security verification" />{config && !token && !error && <p role="status" className="signin-verification-status">Security check in progress. Complete it if prompted.</p>}</>}{mode === 'social' && config?.passwordEnabled && <PasswordSignIn key={intent} config={config} intent={intent} beforeRedirect={beforeRedirect} refreshPrelogin={refreshPrelogin} onBusyChange={setBusy} parentBusy={busy} onEmailStepChange={emailStepChanged} onAuthenticated={onAuthenticated ?? (() => window.location.assign('/account'))}/>}{!embedded && <button className="signin-mode" type="button" disabled={busy} onClick={() => switchMode(mode === 'social' ? 'saml' : 'social')}>{mode === 'social' ? 'Continue with organization SSO' : 'Back to sign-in options'}</button>}{!verifyingEmail && (!embedded || config?.passwordEnabled) && <p className="signin-intent">{intent === 'sign-in' ? 'New to Ovelle? ' : 'Already have an account? '}<button type="button" disabled={busy} onClick={changeIntent}>{intent === 'sign-in' ? 'Sign up' : 'Sign in'}</button></p>}</>
}

export default function AccountSignInPage() {
  const [intent, setIntent] = useState<'sign-in' | 'sign-up'>(new URLSearchParams(window.location.search).get('intent')==='sign-up'?'sign-up':'sign-in')
  return <main className="desktop-approval signin-page"><div className="desktop-approval-brand">ovelle</div><section className="desktop-approval-card" aria-labelledby="signin-title"><h1 id="signin-title">{intent === 'sign-in' ? 'Sign in to Ovelle' : 'Create your Ovelle account'}</h1><p>{intent === 'sign-in' ? 'Use your connected account.' : 'Choose an account to get started.'}</p><AccountSignInForm initialIntent={intent} onIntentChange={setIntent}/></section></main>
}
