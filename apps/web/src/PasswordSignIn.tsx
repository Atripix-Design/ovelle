import { useEffect, useRef, useState } from 'react'
import { Button, Field } from '@ovelle/ui'
import { approvalWindowIntent } from '../../shared/desktop-approval'
import { beginPasswordEmail, loginWithPassword } from './password-client'

type Intent = 'sign-in' | 'sign-up'
const passwordContact = /^#token=[A-Za-z0-9_-]{43}&flow=(password|password-reset)$/

type Config = { csrfToken: string; siteKey: string }
export function PasswordSignIn({ config, intent, beforeRedirect, onAuthenticated, refreshPrelogin, onBusyChange, parentBusy }: { config: Config; intent: Intent; beforeRedirect?: () => void; onAuthenticated: () => void; refreshPrelogin: () => Promise<void>; onBusyChange: (busy: boolean) => void; parentBusy: boolean }) {
  const [email, setEmail] = useState(''), [name, setName] = useState(''), [password, setPassword] = useState('')
  const [reset, setReset] = useState(false), [sent, setSent] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [token, setToken] = useState('')
  const accountWindow = approvalWindowIntent(window.location.search)
  const [verificationLink, setVerificationLink] = useState('')
  const target = useRef<HTMLDivElement>(null), widget = useRef<string | null>(null)
  const flow = reset ? 'reset' : intent === 'sign-up' ? 'signup' : 'login'
  useEffect(() => {
    let active = true
    const render = () => {
      if (!active || !target.current || !window.turnstile || widget.current) return
      widget.current = window.turnstile.render(target.current, { sitekey: config.siteKey, appearance: 'interaction-only', size: 'compact', action: `password_${flow}`,
        callback: value => { if (active) setToken(value) }, 'expired-callback': () => { if (active) setToken('') },
        'error-callback': () => { if (active) { setToken(''); setError('Verification is unavailable. Please try again later.') } } })
    }
    let script = document.querySelector<HTMLScriptElement>('script[data-ovelle-turnstile]')
    if (!script) { script = document.createElement('script'); script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; script.async = true; script.dataset.ovelleTurnstile = 'true'; document.head.append(script) }
    script.addEventListener('load', render)
    const failed = () => { if (active) setError('Verification could not load. Please try again later.') }
    script.addEventListener('error', failed)
    if (window.turnstile) render()
    return () => { active = false; script.removeEventListener('load', render); script.removeEventListener('error', failed); if (widget.current && window.turnstile) window.turnstile.remove(widget.current); widget.current = null }
  }, [config.siteKey, flow])
  const submit = async () => {
    if (sent && accountWindow) {
      try {
        const url = new URL(verificationLink.trim())
        const linkFlow = passwordContact.exec(url.hash)?.[1]
        if (url.origin !== window.location.origin || url.username || url.password || url.search || url.pathname !== '/account/verify-contact' ||
          linkFlow !== (flow === 'reset' ? 'password-reset' : 'password')) throw new Error('Invalid verification link')
        url.searchParams.set('window', accountWindow)
        window.location.assign(url.href)
      } catch { setError('Paste the verification link from the Ovelle email.') }
      return
    }
    if (busy || parentBusy || !token || !email.trim() || (flow === 'signup' && !name.trim()) || (flow === 'login' && !password)) return
    setBusy(true); onBusyChange(true); setError('')
    const used = token; setToken('')
    try {
      if (flow === 'login') {
        await loginWithPassword({ email: email.trim(), password, turnstileToken: used, csrfToken: config.csrfToken })
        setPassword(''); onAuthenticated()
      } else {
        beforeRedirect?.()
        await beginPasswordEmail(flow, { email: email.trim(), displayName: name.trim(), turnstileToken: used, csrfToken: config.csrfToken })
        setSent(true)
        try { await refreshPrelogin() } catch { /* The email request has already been accepted. */ }
      }
    } catch {
      setPassword(''); setError('This request could not be completed. Check your details and try again.')
      try { await refreshPrelogin() } catch { setError('Sign-in is currently unavailable. Please try again later.') }
      if (widget.current && window.turnstile) window.turnstile.reset(widget.current)
    } finally { setBusy(false); onBusyChange(false) }
  }
  return <form className="signin-email" onSubmit={event => { event.preventDefault(); void submit() }}>{!accountWindow && <div className="signin-divider"><span>or</span></div>}
    {sent ? accountWindow ? <>
      <p role="status">If this address can be used, check your email. Copy the Ovelle verification link and paste it here.</p>
      <Field label="Verification link" value={verificationLink} onChange={event => { setVerificationLink(event.target.value); setError('') }}
        maxLength={512} autoComplete="off" spellCheck={false} error={error} />
      <Button type="submit" className="signin-provider" disabled={!verificationLink.trim()}>Verify email</Button>
    </> : <p role="status">If this address can be used, check your email for a link. Open it in this same browser to continue.</p> : <>
      {flow === 'signup' && <Field wrapperClassName="signin-email-field" label="Name" autoComplete="name" maxLength={120} value={name} onChange={event => setName(event.target.value)} disabled={busy}/>}
      <Field wrapperClassName="signin-email-field" label="Email address" type="email" autoComplete="email" placeholder="you@example.org" maxLength={254} value={email} onChange={event => setEmail(event.target.value)} disabled={busy}/>
      {flow === 'login' && <><Field wrapperClassName="signin-email-field" label="Password" type="password" autoComplete="current-password" placeholder="Enter your password" maxLength={256} value={password} onChange={event => setPassword(event.target.value)} disabled={busy}/><button className="signin-forgot" type="button" disabled={busy} onClick={() => { setPassword(''); setToken(''); setReset(true); setError('') }}>Forgot password?</button></>}
      {error && <p role="alert">{error}</p>}
      <div className="signin-verification" ref={target} aria-label="Security verification" />
      <Button type="submit" className="signin-provider" disabled={busy || parentBusy || !token || !email.trim() || (flow === 'signup' && !name.trim()) || (flow === 'login' && !password)}>{flow === 'reset' ? 'Send reset link' : 'Continue with email'}</Button>
      {reset && <button className="signin-mode" type="button" disabled={busy} onClick={() => { setToken(''); setReset(false); setError('') }}>Back to sign-in</button>}
    </>}
  </form>
}
