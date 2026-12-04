import { useEffect, useRef, useState } from 'react'
import { Button, Field } from '@ovelle/ui'
import { approvalWindowIntent } from '../../shared/desktop-approval'
import { beginPasswordEmail, loginWithPassword, verifyPasswordEmailCode } from './password-client'

type Intent = 'sign-in' | 'sign-up'
const completeCode = /^[0-9]{6}$/

type Config = { csrfToken: string; siteKey: string }
export function PasswordSignIn({ config, intent, beforeRedirect, onAuthenticated, refreshPrelogin, onBusyChange, parentBusy, onEmailStepChange, resetEmail }: { config: Config; intent: Intent; beforeRedirect?: () => void; onAuthenticated: () => void; refreshPrelogin: () => Promise<void>; onBusyChange: (busy: boolean) => void; parentBusy: boolean; onEmailStepChange?: (verifying: boolean) => void; resetEmail?: string }) {
  const [email, setEmail] = useState(resetEmail ?? ''), [name, setName] = useState(''), [password, setPassword] = useState('')
  const [reset, setReset] = useState(resetEmail !== undefined), [sent, setSent] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [token, setToken] = useState('')
  const accountWindow = approvalWindowIntent(window.location.search)
  const [code, setCode] = useState('')
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (sent && accountWindow && !busy) form.current?.querySelector<HTMLInputElement>('[autocomplete=one-time-code]')?.focus()
  }, [sent, accountWindow, busy])
  const target = useRef<HTMLDivElement>(null), widget = useRef<string | null>(null)
  const flow = reset ? 'reset' : intent === 'sign-up' ? 'signup' : 'login'
  useEffect(() => {
    if (sent) return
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
  }, [config.siteKey, flow, sent])
  const submit = async () => {
    if (sent && accountWindow && flow !== 'login') {
      if (busy || parentBusy || !completeCode.test(code)) return
      setBusy(true); onBusyChange(true); setError('')
      try {
        await verifyPasswordEmailCode(flow, code)
        window.location.assign(`/account/password?flow=${flow}&window=${accountWindow}`)
      } catch {
        setError('That code didn’t work. Check it or go back to request a new one.')
        setBusy(false); onBusyChange(false)
      }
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
        await beginPasswordEmail(flow, { email: email.trim(), displayName: name.trim(), turnstileToken: used, csrfToken: config.csrfToken, delivery: accountWindow ? 'code' : undefined })
        if (accountWindow) onEmailStepChange?.(true)
        setSent(true)
        if (!accountWindow) {
          try { await refreshPrelogin() } catch { /* The email request was already accepted. */ }
        }
      }
    } catch {
      setPassword(''); setError('This request could not be completed. Check your details and try again.')
      try { await refreshPrelogin() } catch { setError('Sign-in is currently unavailable. Please try again later.') }
      if (widget.current && window.turnstile) window.turnstile.reset(widget.current)
    } finally { setBusy(false); onBusyChange(false) }
  }
  const backToEmail = async () => {
    setBusy(true); onBusyChange(true); setError('')
    try {
      await refreshPrelogin()
      setCode(''); setSent(false); onEmailStepChange?.(false)
    } catch { setError('Couldn’t restart verification. Try again.') }
    finally { setBusy(false); onBusyChange(false) }
  }
  return <form ref={form} className="signin-email" data-email-code={sent && !!accountWindow || undefined} onSubmit={event => { event.preventDefault(); void submit() }}>{!accountWindow && resetEmail === undefined && <div className="signin-divider"><span>or</span></div>}
    {sent ? accountWindow ? <>
      <p className="signin-code-intro" id="signin-code-intro">Enter the 6-digit code from your email to continue.<strong>{email.trim()}</strong></p>
      <Field label="Verification code" wrapperClassName="signin-email-field signin-code-field" inputClassName="signin-code-input"
        value={code} onChange={event => { setCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 6)); setError('') }}
        inputMode="numeric" autoComplete="one-time-code" spellCheck={false} disabled={busy}
        aria-describedby={error ? 'signin-code-intro signin-code-error' : 'signin-code-intro'} aria-invalid={!!error} />
      {error && <p role="alert" id="signin-code-error">{error}</p>}
      <Button type="submit" className="signin-provider" disabled={busy || !completeCode.test(code)}>{busy ? 'Verifying…' : 'Verify email'}</Button>
      <button className="signin-mode signin-code-back" type="button" disabled={busy} onClick={() => void backToEmail()}>Back to email</button>
    </> : <p role="status">If this address can be used, check your email for a link. Open it in this same browser to continue.</p> : <>
      {flow === 'signup' && <Field wrapperClassName="signin-email-field" label="Name" autoComplete="name" maxLength={120} value={name} onChange={event => setName(event.target.value)} disabled={busy}/>}
      {resetEmail === undefined && <Field wrapperClassName="signin-email-field" label={flow==='login'?'Email or username':'Email address'} type={flow==='login'?'text':'email'} autoComplete={flow==='login'?'username':'email'} placeholder={flow==='login'?'Email or username':'you@example.org'} maxLength={254} value={email} onChange={event => setEmail(event.target.value)} disabled={busy}/>}
      {flow === 'login' && <><Field wrapperClassName="signin-email-field" label="Password" type="password" autoComplete="current-password" placeholder="Enter your password" maxLength={256} value={password} onChange={event => setPassword(event.target.value)} disabled={busy}/><button className="signin-forgot" type="button" disabled={busy} onClick={() => { setPassword(''); setToken(''); setReset(true); setError('') }}>Forgot password?</button></>}
      {error && <p role="alert">{error}</p>}
      <div className="signin-verification" ref={target} aria-label="Security verification" />
      <Button type="submit" className="signin-provider" disabled={busy || parentBusy || !token || !email.trim() || (flow === 'signup' && !name.trim()) || (flow === 'login' && !password)}>{flow === 'reset' ? (accountWindow ? 'Send reset code' : 'Send reset link') : 'Continue with email'}</Button>
      {reset && resetEmail === undefined && <button className="signin-mode" type="button" disabled={busy} onClick={() => { setToken(''); setReset(false); setError('') }}>Back to sign-in</button>}
    </>}
  </form>
}
