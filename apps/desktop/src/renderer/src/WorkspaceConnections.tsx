import { useEffect, useState } from 'react'
import { Button, Drawer, RecordRow, Select } from '@ovelle/ui'
import type { GivingRecord } from './WorkspaceGiving'
import stripe from './assets/giving/stripe.svg'
import justGiving from './assets/giving/justgiving.svg'
import square from './assets/giving/square.svg'

const providers = [
  { name:'Square', image:square, description:'Review eligible Square payments and refunds alongside donations.', access:'Payment and refund records and business location details for the connected Square account. Donor matching is confirmed manually.', setup:'Ovelle could not check whether Square is ready. Check your connection and refresh. If this continues, the integration may need to be configured by Ovelle.' },
  { name:'Stripe', image:stripe, description:'Review Stripe payments, refunds and disputes.', access:'Payment activity, refunds and disputes for the connected organization.', setup:'Ovelle could not check whether Stripe is ready. Check your connection and refresh. If this continues, the integration may need to be configured by Ovelle.' },
  { name:'JustGiving', image:justGiving, description:'Connect your charity’s JustGiving reporting data.', access:'Read access to your charity’s donations, fundraising pages, payments and custom codes, subject to the authorizing user’s permissions.', setup:'Ovelle could not check whether JustGiving is ready. Check your connection and refresh. If this continues, the integration may need to be configured by Ovelle.' },
] as const

type Provider = typeof providers[number]
type SquarePreview = {beginTime:string;endTime:string;unlinkedRefundCount:number;payments:{id:string;status:string;amount:number;currency:string;createdAt:string;netAmount:number|null;refundConsistency:string;donorMatch:string;match:null|{linkId:string;recordId:string;needsReview:boolean}}[]}
type StripePreview = {createdLt:number;unlinkedRefundCount:number;unlinkedDisputeCount:number;payments:{id:string;status:string;paid:boolean;amount:number;currency:string;created:number;netAmount:number|null;refundConsistency:string;disputeCount:number;hasUnsettledRefund:boolean;donorMatch:string;match:null|{linkId:string;recordId:string;needsReview:boolean}}[]}
type JustGivingPreview = {start:number;end:number;donations:{reference:string|null;date:string|null;currency:string|null;amount:number|null;status:string|null;frequency:string|null;duplicateReference:boolean}[]}
function providerMoney(amount:number,currency:string) {
  const formatter=new Intl.NumberFormat(undefined,{style:'currency',currency})
  return formatter.format(amount/10**(formatter.resolvedOptions().maximumFractionDigits ?? 2))
}

export function WorkspaceConnections({organizationId,request}:{organizationId:string;request:(input:unknown)=>Promise<unknown>}) {
  const [selected,setSelected] = useState<Provider|null>(null)
  const [squareStatus,setSquareStatus]=useState<'loading'|'unavailable'|'not_authorized'|'authorized'|'revoking'|'attention_required'|'refreshing'>('loading')
  const [stripeStatus,setStripeStatus]=useState<'loading'|'unavailable'|'not_authorized'|'authorization_saved'|'refreshing'|'attention_required'>('loading')
  const [justGivingStatus,setJustGivingStatus]=useState<'loading'|'unavailable'|'not_authorized'|'authorization_saved'|'refreshing'|'attention_required'>('loading')
  const [squareAuthorizationId,setSquareAuthorizationId]=useState(''),[stripeAuthorizationId,setStripeAuthorizationId]=useState(''),[justGivingAuthorizationId,setJustGivingAuthorizationId]=useState('')
  const [revision,setRevision]=useState(0),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[confirmRevoke,setConfirmRevoke]=useState(''),[confirmStripeRetire,setConfirmStripeRetire]=useState(''),[confirmJustGivingRetire,setConfirmJustGivingRetire]=useState('')
  const [preview,setPreview]=useState<SquarePreview|null>(null)
  const [stripePreview,setStripePreview]=useState<StripePreview|null>(null)
  const [justGivingPreview,setJustGivingPreview]=useState<JustGivingPreview|null>(null)
  const [gifts,setGifts]=useState<GivingRecord[]>([]),[matching,setMatching]=useState<string|null>(null),[giftId,setGiftId]=useState('')
  const [stripeMatching,setStripeMatching]=useState<string|null>(null)
  useEffect(()=>{
    let active=true
    request({operation:'squareStatus',organizationId}).then(value=>{
      const result=value as {authorization?:unknown;authorizationId?:unknown},status=result?.authorization
      if(active){setSquareStatus(status==='not_authorized'||status==='authorized'||status==='revoking'||status==='attention_required'||status==='refreshing'?status:'unavailable');setSquareAuthorizationId(typeof result?.authorizationId==='string' && /^[a-f0-9]{64}$/.test(result.authorizationId)?result.authorizationId:'')}
    }).catch(()=>{if(active){setSquareStatus('unavailable');setSquareAuthorizationId('')}})
    return ()=>{active=false}
  },[organizationId,request,revision])
  useEffect(()=>{
    let active=true
    request({operation:'stripeStatus',organizationId}).then(value=>{const result=value as {authorization?:unknown;authorizationId?:unknown},status=result?.authorization;if(active){setStripeStatus(status==='not_authorized'||status==='authorization_saved'||status==='refreshing'||status==='attention_required'?status:'unavailable');setStripeAuthorizationId(typeof result?.authorizationId==='string' && /^[a-f0-9]{64}$/.test(result.authorizationId)?result.authorizationId:'')}}).catch(()=>{if(active){setStripeStatus('unavailable');setStripeAuthorizationId('')}})
    return ()=>{active=false}
  },[organizationId,request,revision])
  useEffect(()=>{
    let active=true
    request({operation:'justGivingStatus',organizationId}).then(value=>{const result=value as {authorization?:unknown;authorizationId?:unknown},status=result?.authorization;if(active){setJustGivingStatus(status==='not_authorized'||status==='authorization_saved'||status==='refreshing'||status==='attention_required'?status:'unavailable');setJustGivingAuthorizationId(typeof result?.authorizationId==='string' && /^[a-f0-9]{64}$/.test(result.authorizationId)?result.authorizationId:'')}}).catch(()=>{if(active){setJustGivingStatus('unavailable');setJustGivingAuthorizationId('')}})
    return ()=>{active=false}
  },[organizationId,request,revision])
  const act=async(operation:'squareStart'|'squareRevoke'|'stripeStart'|'stripeRetire'|'justGivingStart'|'justGivingRetire')=>{
    setBusy(true);setMessage('')
    try {
      const result=await request({operation,organizationId,idempotencyKey:crypto.randomUUID(),...(operation==='squareRevoke'?{confirmFullAuthorizationRevocation:true,authorizationId:confirmRevoke}:operation==='stripeRetire'?{confirmedRemovedInStripe:true,authorizationId:confirmStripeRetire}:operation==='justGivingRetire'?{confirmedRemovedInBlackbaud:true,authorizationId:confirmJustGivingRetire}:{})}) as {opened?:boolean;outcome?:string;retired?:boolean}
      if(operation==='squareStart'||operation==='stripeStart'||operation==='justGivingStart')setMessage(result.opened?`${operation==='squareStart'?'Square':operation==='stripeStart'?'Stripe':'Blackbaud'} opened in your browser. Return here and refresh after authorizing.`:'The browser could not be opened.')
      else if(operation==='stripeRetire')setMessage(result.retired?'Ovelle stopped using the saved Stripe authorization.':'The saved authorization could not be retired.')
      else if(operation==='justGivingRetire')setMessage(result.retired?'Ovelle stopped using the saved JustGiving authorization.':'The saved authorization could not be retired.')
      else setMessage(result.outcome==='revoked'?'Square authorization was revoked.': 'The revocation could not be confirmed. Check Square before trying again.')
      setConfirmRevoke('');setConfirmStripeRetire('');setConfirmJustGivingRetire('');setPreview(null);setStripePreview(null);setJustGivingPreview(null);setRevision(n=>n+1)
    } catch {setMessage('The request could not be confirmed. Refresh the status before trying again.')}
    finally {setBusy(false)}
  }
  const reviewJustGiving=async()=>{
    setBusy(true);setMessage('');setJustGivingPreview(null)
    try {const value=await request({operation:'justGivingPreview',organizationId}) as JustGivingPreview;if(!value || !Array.isArray(value.donations) || !Number.isSafeInteger(value.start) || !Number.isSafeInteger(value.end))throw new Error();setJustGivingPreview(value)}
    catch {setMessage('JustGiving donations could not be loaded. Check the authorization and try again.')}
    finally {setBusy(false)}
  }
  const reviewStripe=async()=>{
    setBusy(true);setMessage('');setStripePreview(null)
    try {const [value,giving]=await Promise.all([request({operation:'stripePreview',organizationId}) as Promise<StripePreview>,request({operation:'giving',organizationId}) as Promise<{records:GivingRecord[]}>]);if(!value || !Array.isArray(value.payments) || !Number.isSafeInteger(value.createdLt) || !Number.isSafeInteger(value.unlinkedRefundCount) || !Number.isSafeInteger(value.unlinkedDisputeCount) || !giving || !Array.isArray(giving.records))throw new Error();setStripePreview(value);setGifts(giving.records);setStripeMatching(null);setGiftId('')}
    catch {setMessage('Stripe transactions could not be loaded. Check the authorization and try again.')}
    finally {setBusy(false)}
  }
  const changeStripeMatch=async(operation:'stripeLink'|'stripeUnlink',chargeId:string,linkId?:string)=>{
    setBusy(true);setMessage('')
    try {await request({operation,organizationId,chargeId,idempotencyKey:crypto.randomUUID(),...(operation==='stripeLink'?{recordId:giftId}:{linkId})});await reviewStripe()}
    catch {setMessage('The match could not be confirmed. Refresh payments before trying again.')}
    finally {setBusy(false)}
  }
  const review=async()=>{
    setBusy(true);setMessage('');setPreview(null)
    try {
      const [value,giving]=await Promise.all([request({operation:'squarePreview',organizationId}) as Promise<SquarePreview>,request({operation:'giving',organizationId}) as Promise<{records:GivingRecord[]}>])
      if (!value || !Array.isArray(value.payments) || typeof value.beginTime!=='string' || typeof value.endTime!=='string' || !Number.isSafeInteger(value.unlinkedRefundCount)) throw new Error()
      if (!giving || !Array.isArray(giving.records)) throw new Error()
      setPreview(value);setGifts(giving.records);setMatching(null);setGiftId('')
    } catch {setMessage('Square transactions could not be loaded. Check the authorization and try again.')}
    finally {setBusy(false)}
  }
  const changeMatch=async(operation:'squareLink'|'squareUnlink',paymentId:string,linkId?:string)=>{
    setBusy(true);setMessage('')
    try {
      await request({operation,organizationId,paymentId,idempotencyKey:crypto.randomUUID(),...(operation==='squareLink'?{recordId:giftId}:{linkId})})
      await review()
    } catch {setMessage('The match could not be confirmed. Refresh payments before trying again.')}
    finally {setBusy(false)}
  }
  const selectedPayment=preview?.payments.find(payment=>payment.id===matching)
  const matchingGifts=gifts.filter(gift=>gift.status==='received' && !gift.squareCheckedThrough && !gift.stripeCheckedThrough && selectedPayment?.currency==='USD' && gift.amountCents===selectedPayment.netAmount)
  const selectedStripePayment=stripePreview?.payments.find(payment=>payment.id===stripeMatching)
  const matchingStripeGifts=gifts.filter(gift=>gift.status==='received' && !gift.squareCheckedThrough && !gift.stripeCheckedThrough && selectedStripePayment?.currency==='USD' && gift.amountCents===selectedStripePayment.netAmount)
  const selectedStatus = selected?.name==='Square' ? squareStatus : selected?.name==='Stripe' ? stripeStatus : justGivingStatus
  return <div className="workspace-admin">
    <section className="workspace-panel">
      <div className="workspace-panel-head"><div><h2>External connections</h2><p>Review available donation sources and the access each connection requests.</p></div></div>
      <ul className="workspace-record-list" aria-label="Donation sources">{providers.map(provider=><li key={provider.name}>
        <RecordRow title={provider.name} subtitle={provider.description} leading={<span className="giving-provider-image"><img src={provider.image} alt="" /></span>}
          actions={<Button size="compact" variant="secondary" aria-haspopup="dialog" onClick={()=>setSelected(provider)}>Review connection</Button>} />
      </li>)}</ul>
    </section>
    <Drawer dismissOnOutsideClick={!busy} open={Boolean(selected)} title={`Connect ${selected?.name ?? ''}`} description="Review the access this connection would request." onOpenChange={open=>{if(!open){setSelected(null);setConfirmRevoke('');setConfirmStripeRetire('');setConfirmJustGivingRetire('');setMessage('');setPreview(null);setStripePreview(null);setJustGivingPreview(null)}}}>
      {selected && <>
      <div className="workspace-form giving-connection"><div className="giving-provider-detail"><span className="giving-provider-image"><img src={selected.image} alt="" /></span><div><strong>{selected.name}</strong><p>{selected.name==='JustGiving' && justGivingStatus==='authorization_saved'?'Authorization saved · data access not verified':selected.name==='JustGiving' && justGivingStatus==='attention_required'?'Authorization needs attention':selected.name==='JustGiving' && justGivingStatus==='refreshing'?'Credential refresh pending':selected.name==='Stripe' && stripeStatus==='authorization_saved'?'Authorization saved · provider status not checked':selected.name==='Stripe' && stripeStatus==='attention_required'?'Authorization needs attention':selected.name==='Stripe' && stripeStatus==='refreshing'?'Credential refresh pending':selected.name==='Square' && squareStatus==='authorized'?'Authorization saved · provider status not checked':selected.name==='Square' && squareStatus==='revoking'?'Revocation unconfirmed':selected.name==='Square' && squareStatus==='attention_required'?'Authorization needs attention':selected.name==='Square' && squareStatus==='refreshing'?'Credential refresh pending':selectedStatus==='loading'?'Checking connection':selectedStatus==='unavailable'?'Status unavailable':'Not connected'}</p></div></div>
        {selected.name==='JustGiving' && justGivingStatus==='authorization_saved' ? <><p>Authorization was saved. Review recent reports below; they are not imported into Giving.</p><Button variant="secondary" disabled={busy} onClick={()=>void reviewJustGiving()}>Review donations</Button></> : selected.name==='JustGiving' && justGivingStatus==='attention_required' ? <p>The credential refresh could not be confirmed. Remove the app in Blackbaud, then remove access here before reconnecting.</p> : selected.name==='JustGiving' && justGivingStatus==='refreshing' ? <p>A credential refresh is in progress. Refresh the status after ten minutes if it does not finish.</p> : selected.name==='Stripe' && stripeStatus==='authorization_saved' ? <><p>Review recent Stripe payments below and match eligible payments to recorded donations. To revoke authorization, uninstall the app from Stripe's installed apps page.</p><Button variant="secondary" disabled={busy} onClick={()=>void reviewStripe()}>Review recent payments</Button></> : selected.name==='Stripe' && stripeStatus==='attention_required' ? <p>The credential refresh could not be confirmed. Uninstall the app in Stripe, then remove access here before reconnecting.</p> : selected.name==='Stripe' && stripeStatus==='refreshing' ? <p>A credential refresh is in progress. Refresh the status after ten minutes if it does not finish.</p> : selected.name==='Square' && squareStatus==='authorized' ? <><p>Review recent Square payments below. Importing them as donations is not yet available.</p><Button variant="secondary" disabled={busy} onClick={()=>void review()}>Review recent payments</Button></> : selected.name==='Square' && squareStatus==='revoking' ? <p>The revocation could not be confirmed. Check your Square account before taking further action.</p> : selected.name==='Square' && squareStatus==='attention_required' ? <p>A credential refresh could not be confirmed. You can revoke the authorization and reconnect.</p> : selected.name==='Square' && squareStatus==='refreshing' ? <p>A credential refresh is pending. Refresh the status; if it remains pending, contact support before reconnecting.</p> : (selected.name==='Square' && squareStatus==='not_authorized') || (selected.name==='Stripe' && stripeStatus==='not_authorized') || (selected.name==='JustGiving' && justGivingStatus==='not_authorized') ? null : selectedStatus==='loading' ? <p>Checking whether this connection is available.</p> : <div><h3>Connection status unavailable</h3><p>{selected.setup}</p></div>}
        {confirmRevoke && <p>Square will revoke all authorization tokens for this app and Square account. Select Confirm revoke to continue.</p>}
        {confirmStripeRetire && <p>First uninstall the app in Stripe. Then confirm below to stop Ovelle using the saved authorization and allow a new connection. Ovelle cannot verify that Stripe removed the app. Requests already in progress may finish.</p>}
        {confirmJustGivingRetire && <p>First disconnect the app in Blackbaud Marketplace. Then confirm below to stop Ovelle using the saved authorization and allow a new connection. Ovelle cannot verify that Blackbaud removed the app. Requests already in progress may finish.</p>}
        <div className="giving-connection-actions">
        <div className="live-actions">{selected.name==='JustGiving' && justGivingStatus==='not_authorized' ? <Button disabled={busy} onClick={()=>void act('justGivingStart')}>Connect</Button> : selected.name==='JustGiving' && (justGivingStatus==='authorization_saved'||justGivingStatus==='attention_required') ? <Button variant="secondary" disabled={busy || !justGivingAuthorizationId} onClick={()=>confirmJustGivingRetire?void act('justGivingRetire'):setConfirmJustGivingRetire(justGivingAuthorizationId)}>{confirmJustGivingRetire?'Confirm removal':'Remove access'}</Button> : selected.name==='Stripe' && stripeStatus==='not_authorized' ? <Button disabled={busy} onClick={()=>void act('stripeStart')}>Connect</Button> : selected.name==='Stripe' && (stripeStatus==='authorization_saved'||stripeStatus==='attention_required') ? <Button variant="secondary" disabled={busy || !stripeAuthorizationId} onClick={()=>confirmStripeRetire?void act('stripeRetire'):setConfirmStripeRetire(stripeAuthorizationId)}>{confirmStripeRetire?'Confirm removal':'Remove access'}</Button> : selected.name==='Square' && squareStatus==='not_authorized' ? <Button disabled={busy} onClick={()=>void act('squareStart')}>Connect</Button> : selected.name==='Square' && (squareStatus==='authorized'||squareStatus==='attention_required') ? <Button disabled={busy || !squareAuthorizationId} onClick={()=>confirmRevoke?void act('squareRevoke'):setConfirmRevoke(squareAuthorizationId)}>{confirmRevoke?'Confirm revoke':'Revoke access'}</Button> : null}</div>
          <Button variant="quiet" disabled={busy} onClick={()=>setRevision(n=>n+1)}>Refresh status</Button>
        </div>
        {message && <p role="status">{message}</p>}
        <section className="giving-connection-access"><h3>Information requested</h3><p>{selected.access}</p><p>No account information is shared until you authorize a configured connection.</p></section>
        {selected.name==='JustGiving' && <p>An organization administrator or user with Marketplace permissions must first connect the app in Blackbaud Marketplace. The authorizing user also needs JustGiving Data permission.</p>}
        {justGivingPreview && selected.name==='JustGiving' && <div><h3>Recent JustGiving donations</h3><p>Report for the last 30 days, checked through {new Date(justGivingPreview.end).toLocaleDateString()}. Provider status is shown as reported. This provider report is in preview; records are not imported or included in totals.</p>{justGivingPreview.donations.length ? <ul className="workspace-record-list">{justGivingPreview.donations.map((donation,index)=><li key={`${donation.reference ?? 'unknown'}-${index}`}><RecordRow title={donation.reference ? `Donation · ${donation.reference}` : 'Donation · reference unavailable'} subtitle={`${donation.date ?? 'Date unavailable'} · ${donation.status ?? 'Status unavailable'}${donation.frequency ? ` · ${donation.frequency}` : ''}${donation.duplicateReference ? ' · Duplicate reference needs review' : ''}`} details={donation.amount!==null && donation.currency ? new Intl.NumberFormat(undefined,{style:'currency',currency:donation.currency}).format(donation.amount) : 'Amount unavailable'} /></li>)}</ul> : <p>No donations found in this period.</p>}</div>}
        {stripePreview && selected.name==='Stripe' && <div><h3>Recent Stripe payments</h3><p>Last 90 days, checked through {new Date(stripePreview.createdLt*1000).toLocaleDateString()}. Later changes require another review. Matching does not create a donation or verify the donor.</p>{(stripePreview.unlinkedRefundCount>0 || stripePreview.unlinkedDisputeCount>0) && <p>Some refunds or disputes could not be matched to payments in this period.</p>}{stripePreview.payments.length ? <ul className="workspace-record-list">{stripePreview.payments.map(payment=><li key={payment.id}><RecordRow title={`Stripe payment · ${payment.status}`} subtitle={`${new Date(payment.created*1000).toLocaleDateString()} · ${payment.donorMatch==='needs_review'?'Donor needs review':'No donor identified'} · ${payment.disputeCount?'Dispute needs review':payment.netAmount!==null?`Net ${providerMoney(payment.netAmount,payment.currency)}`:'Refund or payment status needs review'}${payment.match?(payment.match.needsReview?' · Match needs review':' · Matched to a donation'):''}`} details={providerMoney(payment.amount,payment.currency)} actions={payment.match?<Button variant="quiet" disabled={busy} onClick={()=>void changeStripeMatch('stripeUnlink',payment.id,payment.match!.linkId)}>Remove match</Button>:<Button variant="quiet" disabled={busy || payment.currency!=='USD' || !payment.netAmount} onClick={()=>{setStripeMatching(payment.id);setGiftId('')}}>Match donation</Button>} /></li>)}</ul> : <p>No payments found in this period.</p>}</div>}
        {preview && <div><h3>Recent Square payments</h3><p>Last 90 days, checked through {new Date(preview.endTime).toLocaleDateString()}. Square updates can take time to appear. Matching does not create a donation or verify the donor.</p>{preview.unlinkedRefundCount>0 && <p>{preview.unlinkedRefundCount} refunds could not be matched to payments in this period.</p>}{preview.payments.length ? <ul className="workspace-record-list">{preview.payments.map(payment=><li key={payment.id}><RecordRow title={`Square payment · ${payment.status.toLowerCase()}`} subtitle={`${new Date(payment.createdAt).toLocaleDateString()} · ${payment.donorMatch==='needs_review'?'Donor needs review':'No donor identified'} · ${payment.netAmount!==null?`Net ${providerMoney(payment.netAmount,payment.currency)}`:'Refund total needs review'}${payment.match?(payment.match.needsReview?' · Match needs review':' · Matched to a donation'):''}`} details={providerMoney(payment.amount,payment.currency)} actions={payment.match?<Button variant="quiet" disabled={busy} onClick={()=>void changeMatch('squareUnlink',payment.id,payment.match!.linkId)}>Remove match</Button>:<Button variant="quiet" disabled={busy || payment.status!=='COMPLETED' || payment.currency!=='USD' || !payment.netAmount || payment.refundConsistency!=='matched'} onClick={()=>{setMatching(payment.id);setGiftId('')}}>Match donation</Button>} /></li>)}</ul> : <p>No payments found in this period.</p>}</div>}
        {selectedStripePayment && selected?.name==='Stripe' && <div className="workspace-form"><h3>Match to a recorded donation</h3><p>Confirm the donor yourself. Only received USD gifts with the same net amount are shown. The match is a snapshot and does not update the gift if Stripe changes later.</p><Select label="Recorded donation" value={giftId} disabled={busy} onValueChange={setGiftId} options={[{value:'',label:'Choose a donation'},...matchingStripeGifts.map(gift=>({value:gift.id,label:`${gift.supporter} · ${gift.fund} · ${gift.date}`}))]} />{!matchingStripeGifts.length && <p>No matching received gifts were found in the loaded records.</p>}<Button disabled={busy || !giftId} onClick={()=>void changeStripeMatch('stripeLink',selectedStripePayment.id)}>Confirm match</Button></div>}
        {selectedPayment && <div className="workspace-form"><h3>Match to a recorded donation</h3><p>Confirm the donor yourself. Only received USD gifts with the same net amount are shown. The match is a snapshot and does not update the gift if Square changes later.</p><Select label="Recorded donation" value={giftId} disabled={busy} onValueChange={setGiftId} options={[{value:'',label:'Choose a donation'},...matchingGifts.map(gift=>({value:gift.id,label:`${gift.supporter} · ${gift.fund} · ${gift.date}`}))]} />{!matchingGifts.length && <p>No matching received gifts were found in the loaded records.</p>}<Button disabled={busy || !giftId} onClick={()=>void changeMatch('squareLink',selectedPayment.id)}>Confirm match</Button></div>}


      </div>
      </>}
    </Drawer>
  </div>
}
