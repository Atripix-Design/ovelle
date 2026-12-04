import { useEffect, useState } from 'react'
import { Button, RecordDialog } from '@ovelle/ui'
import { PasswordSignIn } from './PasswordSignIn'
import { browserAccount, prelogin, type BrowserAccount } from './browser-account-client'
import { completeBrowserPasskey, loadBrowserPasskeys, type BrowserPasskeys } from './browser-passkey'
import { rememberVolunteerSignIn } from './volunteer-sign-in'

const addedOn = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function VolunteerPasskeyDialog({ account, onClose, onAccountChanged }: {
  account: BrowserAccount
  onClose: () => void
  onAccountChanged: (account: BrowserAccount) => void
}) {
  const [details, setDetails] = useState<BrowserPasskeys>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let active = true
    void loadBrowserPasskeys().then(value => { if (active) setDetails(value) }, () => { if (active) setLoadFailed(true) })
    return () => { active = false }
  }, [])

  async function addPasskey() {
    if (pending) return
    setPending(true)
    setError('')
    setNotice('')
    try {
      const current = await loadBrowserPasskeys()
      setDetails(current)
      if (current.registration === 'sign-in' || current.registration === 'limit') return
      let csrf = account.csrf
      if (current.registration === 'verify') {
        await completeBrowserPasskey(csrf, 'step-up')
        const verified = await browserAccount()
        if (verified?.assurance !== 'passkey' || verified.email !== account.email) throw new Error('unavailable')
        csrf = verified.csrf
        onAccountChanged(verified)
      }
      await completeBrowserPasskey(csrf, 'register')
      const updated = await browserAccount()
      if (updated?.assurance !== 'passkey' || updated.email !== account.email) throw new Error('unavailable')
      onAccountChanged(updated)
      setDetails(await loadBrowserPasskeys())
      setNotice('Passkey added.')
    } catch {
      setError('The passkey setup did not finish. Check the list before trying again.')
      const latest = await loadBrowserPasskeys().catch(() => undefined)
      if (latest) setDetails(latest)
    } finally { setPending(false) }
  }

  return <RecordDialog title="Manage passkeys" busy={pending} onClose={onClose} className="volunteer-security-dialog">
    {loadFailed ? <p role="alert">Passkeys could not load. Close this window and try again.</p>
      : !details ? <p role="status">Loading passkeys…</p> : <>
        {details.passkeys.length > 0 ? <ul className="volunteer-passkey-list" aria-label="Registered passkeys">
          {details.passkeys.map((passkey, index) => <li key={index}>
            <strong>{passkey.name}</strong>
            <span>Added {addedOn.format(passkey.createdAt)}{passkey.disabledAt !== null ? ' · Inactive' : ''}</span>
          </li>)}
        </ul> : <p>No passkeys added yet.</p>}
        <div className="volunteer-setting-row">
          {details.registration === 'sign-in' ? <a href="/account/sign-in?return=volunteer">Sign in again to add a passkey</a>
            : details.registration === 'limit' ? <p>This account has reached its passkey limit.</p>
              : <Button disabled={pending} onClick={() => void addPasskey()}>{pending ? 'Adding…' : 'Add a passkey'}</Button>}
        </div>
      </>}
    {notice && <p role="status">{notice}</p>}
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
