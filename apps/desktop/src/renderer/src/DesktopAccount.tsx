import { useEffect, useState } from 'react'
import { AccountMenu, LoadingBoundary, RecordDialog, Switch, useOvelleSettings } from '@ovelle/ui'
import { useUpdateDesktopAppearance } from './desktop-appearance'
import type { AccountProfile } from '../../contracts/workflow'
import './desktop-account.css'

type Request = (input: unknown) => Promise<unknown>

function AccountDetails({ guest, organization, request }: { guest: boolean; organization?: string; request: Request }) {
  const [account, setAccount] = useState<AccountProfile>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (guest) return
    let current = true
    void request({ operation: 'accountProfile' }).then(value => {
      if (current) setAccount(value as AccountProfile)
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [guest, request])
  if (failed) return <p role="alert">Profile couldn’t be loaded. Reopen Profile to try again.</p>
  return <LoadingBoundary loading={!guest && !account} label="Loading profile">
    <dl className="desktop-account-details">
      <div><dt>Name</dt><dd>{guest ? 'Guest' : account?.displayName || 'Account name'}</dd></div>
      {!guest && <div><dt>Email</dt><dd>{account?.email || 'Email address'}</dd></div>}
      {organization && <div><dt>Workspace</dt><dd>{organization}</dd></div>}
      {guest && <div><dt>Session</dt><dd>Local to this device</dd></div>}
    </dl>
  </LoadingBoundary>
}

function AppearanceSettings() {
  const { glassFrost = 35, reduceTransparency = false, reduceMotion = false } = useOvelleSettings()
  const update = useUpdateDesktopAppearance()
  return <div className="desktop-account-settings">
    <label className="desktop-account-frost">
      <span>Glass frost</span><output>{glassFrost}%</output>
      <input aria-label="Glass frost" type="range" min={0} max={100} value={glassFrost}
        disabled={reduceTransparency} onChange={event => update({ glassFrost: event.target.valueAsNumber })} />
    </label>
    <Switch label="Reduce transparency" checked={reduceTransparency} onChange={event => update({ reduceTransparency: event.target.checked })} />
    <Switch label="Reduce motion" checked={reduceMotion} onChange={event => update({ reduceMotion: event.target.checked })} />
  </div>
}

export function DesktopAccount({ guest, organization, busy, request, onSignOut, onOpenChange }: {
  guest: boolean; organization?: string; busy: boolean; request: Request; onSignOut: () => void; onOpenChange: (open: boolean) => void
}) {
  const [dialog, setDialog] = useState<'Profile' | 'Settings' | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  useEffect(() => {
    onOpenChange(menuOpen || !!dialog)
    return () => onOpenChange(false)
  }, [menuOpen, dialog, onOpenChange])
  return <>
    <AccountMenu title={guest ? 'Guest' : 'Ovelle account'} subtitle={organization}
      signOutDisabled={busy} onOpenChange={setMenuOpen}
      onProfile={() => setDialog('Profile')} onSettings={() => setDialog('Settings')} onSignOut={onSignOut} />
    {dialog && <RecordDialog title={dialog} material="soft-glass" onClose={() => setDialog(null)}
      description={dialog === 'Settings' ? 'Appearance preferences for this device.' : undefined}>
      {dialog === 'Profile' ? <AccountDetails guest={guest} organization={organization} request={request} /> : <AppearanceSettings />}
    </RecordDialog>}
  </>
}
