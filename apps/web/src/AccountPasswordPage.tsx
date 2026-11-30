import { useEffect, useState } from 'react'
import { Button, Field } from '@ovelle/ui'
import { approvalWindowIntent } from '../../shared/desktop-approval'
import { createPassword, passwordFlowCsrf } from './password-client'
import './desktop-approval.css'

export default function AccountPasswordPage() {
  const params = new URLSearchParams(window.location.search)
  const accountWindow = approvalWindowIntent(`?window=${params.get('window')}`)
  const approval = `/desktop/authorize?window=${accountWindow}`
  const candidate = params.get('flow')
  const flow = candidate === 'signup' || candidate === 'reset' ? candidate : null
  const [ready, setReady] = useState(false), [password, setPassword] = useState(''), [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState(flow ? '' : 'This request is invalid. Start again.')
  const [done, setDone] = useState(false)
  useEffect(() => {
    let active = true
    if (flow) void passwordFlowCsrf(flow).then(() => { if (active) setReady(true) }).catch(() => { if (active) setError('This request has expired. Start again in the browser where you requested it.') })
    return () => { active = false }
  }, [flow])
  const submit = async () => {
    if (!flow || busy || !ready || password.length < 12 || password !== confirmation) return
    setBusy(true); setError('')
    try {
      await createPassword(flow, password)
      setPassword(''); setConfirmation('')
      if (flow === 'signup') {
        try { const channel = new BroadcastChannel('ovelle-password-complete'); channel.postMessage('complete'); channel.close() } catch { /* Session remains available without a second tab. */ }
        window.location.assign(accountWindow ? `/account?window=${accountWindow}` : '/account')
      } else setDone(true)
    } catch { setPassword(''); setConfirmation(''); setError('The password could not be saved. Start again if your link has expired.') }
    finally { setBusy(false) }
  }
  return <main className="desktop-approval signin-page" data-account-window={!!accountWindow || undefined}><div className="desktop-approval-brand">ovelle</div><section className="desktop-approval-card">
    <h1>{flow === 'reset' ? 'Choose a new password' : 'Create a password'}</h1>
    {done ? <><p>Your password has been updated. Sign in with your new password.</p><a href={accountWindow ? approval : "/account/sign-in"}>Return to sign in</a></> : <>
      <p>Use at least 12 characters.</p>{error && <p role="alert">{error}</p>}
      <form onSubmit={event => { event.preventDefault(); void submit() }}><div className="account-fields"><Field label="Password" type="password" autoComplete="new-password" maxLength={256} value={password} onChange={event => setPassword(event.target.value)} disabled={busy || !ready}/>
      <Field label="Confirm password" type="password" autoComplete="new-password" maxLength={256} value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={busy || !ready}/></div>
      <Button type="submit" disabled={busy || !ready || password.length < 12 || password !== confirmation}>{busy ? 'Saving…' : 'Continue'}</Button></form>
    </>}
  </section></main>
}
