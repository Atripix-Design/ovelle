import { useEffect, useState } from 'react'
import { Button, RecordDialog } from '@ovelle/ui'
import { PasswordSignIn } from './PasswordSignIn'
import { browserAccount, prelogin, type BrowserAccount } from './browser-account-client'
import { completeBrowserPasskey, type PasskeyAction } from './browser-passkey'
import { rememberVolunteerSignIn } from './volunteer-sign-in'

export function VolunteerPasskeyDialog({ account, onClose, onVerified }: {
  account: BrowserAccount
  onClose: () => void
  onVerified: (account: BrowserAccount) => void
}) {
  const [pending, setPending] = useState<PasskeyAction | null>(null)
  const [error, setError] = useState('')
  const verified = account.assurance === 'passkey'

  async function verify(action: PasskeyAction) {
    if (pending) return
    setPending(action)
    setError('')
    try {
      await completeBrowserPasskey(account.csrf, action)
      const updated = await browserAccount()
      if (updated?.assurance !== 'passkey' || updated.email !== account.email) throw new Error('unavailable')
      onVerified(updated)
    } catch {
      setError('The passkey check did not finish. You can try again or close this and continue.')
    } finally { setPending(null) }
  }

  return <RecordDialog title={verified ? 'Manage passkeys' : 'Verify with a passkey'}
    description={verified ? 'Add a passkey for another device or verify again on this device.' : 'Add a passkey to secure your account, or verify one you already use.'}
    busy={!!pending} onClose={onClose} className="volunteer-security-dialog"
    footer={<Button variant="quiet" disabled={!!pending} onClick={onClose}>{verified ? 'Close' : 'Not now'}</Button>}>
    <div className="volunteer-security-actions">
      <Button data-record-autofocus disabled={!!pending} onClick={() => void verify('register')}>{pending === 'register' ? 'Adding…' : 'Add a passkey'}</Button>
      <Button variant="secondary" disabled={!!pending} onClick={() => void verify('step-up')}>{pending === 'step-up' ? 'Verifying…' : 'Use existing passkey'}</Button>
    </div>
    {error && <p role="alert">{error}</p>}
  </RecordDialog>
}

export function VolunteerPasswordDialog({ email, onClose }: { email: string; onClose: () => void }) {
  const [config, setConfig] = useState<Awaited<ReturnType<typeof prelogin>> | null>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    void prelogin().then(value => { if (active) setConfig(value) }, () => { if (active) setConfig(null) })
    return () => { active = false }
  }, [])

  return <RecordDialog title="Change password" description={`Send a reset link to ${email} if your account uses an Ovelle password.`}
    busy={busy} onClose={onClose} className="volunteer-security-dialog">
    {config === undefined ? <p role="status">Preparing password reset…</p>
      : config?.passwordEnabled ? <PasswordSignIn config={config} intent="sign-in" resetEmail={email}
        beforeRedirect={rememberVolunteerSignIn} onAuthenticated={onClose} onBusyChange={setBusy} parentBusy={busy}
        refreshPrelogin={async () => { setConfig(await prelogin()) }}/>
        : <p role="status">Password reset is currently unavailable.</p>}
  </RecordDialog>
}
