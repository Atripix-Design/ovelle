import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@ovelle/ui'
import { acceptStaffInvitation, previewStaffInvitation, takeInvitationToken } from './staff-invitation-client'
import './desktop-approval.css'

const token = window.location.pathname === '/account/staff-invitation'
  ? takeInvitationToken(new URL(window.location.href), value => window.history.replaceState(null, '', value)) : null
type Account = { email: string; assurance: string; csrf: string }
type View = { kind:'loading'|'sign-in'|'unavailable'|'accepted' } | { kind:'ready'; account:Account; organizationName:string; requiresPasskey:boolean }
const secretPattern=/^[A-Za-z0-9_-]{43}$/

async function currentAccount(): Promise<Account | null> {
  const response=await fetch('/api/v1/me',{credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'})
  if(response.status===401)return null
  if(!response.ok)throw new Error('unavailable')
  const body:unknown=await response.json()
  if(!body || typeof body!=='object')throw new Error('unavailable')
  const value=body as {account?:{email?:unknown};session?:{assurance?:unknown};csrfToken?:unknown}
  if(typeof value.account?.email!=='string' || typeof value.session?.assurance!=='string' || typeof value.csrfToken!=='string' || !secretPattern.test(value.csrfToken))throw new Error('unavailable')
  return {email:value.account.email,assurance:value.session.assurance,csrf:value.csrfToken}
}

export default function StaffInvitationPage() {
  const [view,setView]=useState<View>({kind:'loading'}),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const key=useRef(crypto.randomUUID())
  const check=useCallback(async()=>{
    if(!token){setView({kind:'unavailable'});return}
    setBusy(true);setError('')
    try {
      const account=await currentAccount()
      if(!account){setView({kind:'sign-in'});return}
      const preview=await previewStaffInvitation(token)
      if(preview.state!=='pending'){setView({kind:'unavailable'});return}
      setView({kind:'ready',account,organizationName:preview.organizationName,requiresPasskey:preview.requiresPasskey})
    } catch {setView({kind:'unavailable'})} finally {setBusy(false)}
  },[])
  useEffect(()=>{void check()},[check])
  async function accept() {
    if(!token || view.kind!=='ready' || busy)return
    setBusy(true);setError('')
    try {await acceptStaffInvitation(token,view.account.csrf,key.current);setView({kind:'accepted'})}
    catch {setError('The invitation could not be accepted. Use the email address it was sent to and complete passkey verification if required, then try again.')}
    finally {setBusy(false)}
  }
  return <main className="desktop-approval signin-page"><div className="desktop-approval-brand">ovelle</div><section className="desktop-approval-card">
    <h1>Staff invitation</h1>
    {view.kind==='loading' && <p role="status">Checking your invitation…</p>}
    {view.kind==='unavailable' && <p role="alert">This invitation is unavailable or expired. Open the link from your email again, or ask your organization for a new invitation.</p>}
    {view.kind==='sign-in' && <><p>Sign in or create an account using the email address that received the invitation. Keep this tab open, then return here.</p><p><a href="/account/sign-in?intent=sign-up&return=account" target="_blank" rel="noopener noreferrer">Create an account</a> · <a href="/account/sign-in?return=account" target="_blank" rel="noopener noreferrer">Sign in</a></p><Button disabled={busy} onClick={()=>void check()}>Check sign-in</Button></>}
    {view.kind==='ready' && <><p>You’ve been invited to join <strong>{view.organizationName}</strong>.</p><p>Signed in as {view.account.email}.</p>
      {view.requiresPasskey && view.account.assurance!=='passkey' ? <><p>This access requires two-factor verification with a passkey.</p><p><a href="/account?purpose=staff" target="_blank" rel="noopener noreferrer">Set up or verify your passkey</a></p><Button disabled={busy} onClick={()=>void check()}>Check verification</Button></>
        : <Button disabled={busy} onClick={()=>void accept()}>Accept invitation</Button>}
      <p>If this is not the invited email address, sign out in the account tab and sign in with the correct address.</p>
    </>}
    {view.kind==='accepted' && <p role="status">Invitation accepted. You can now sign in to the Ovelle app.</p>}
    {error && <p role="alert">{error}</p>}
  </section></main>
}
