import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { beginStripeConnection, finishStripeConnection, type StripeConnectionConfig } from '../../../src/cloudflare/stage0/giving/stripe-connection'
import { previewStripeTransactions } from '../../../src/cloudflare/stage0/giving/stripe-preview'
import { linkStripePayment, unlinkStripePayment } from '../../../src/cloudflare/stage0/giving/stripe-link'
import { createGivingRecord, listGivingRecords } from '../../../src/cloudflare/stage0/giving/records'
import { beginSquareConnection, finishSquareConnection, type SquareConnectionConfig } from '../../../src/cloudflare/stage0/giving/square-connection'
import { linkSquarePayment } from '../../../src/cloudflare/stage0/giving/square-link'
import { handleStripeRequest } from '../../../src/cloudflare/stage0/giving/stripe-routes'

const provider={clientId:'ca_fixture',developerKey:'rk_test_fixture',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/stripe/callback',livemode:false}
const fetcher:typeof fetch=async input=>{
  const path=new URL(String(input)).pathname
  if(path==='/v1/oauth/token')return Response.json({access_token:'secret-access',refresh_token:'secret-refresh',stripe_user_id:'acct_fixture',scope:'stripe_apps',token_type:'bearer',livemode:false})
  if(path==='/v1/charges')return Response.json({object:'list',url:path,has_more:false,data:[{object:'charge',livemode:false,id:'ch_one',status:'succeeded',paid:true,amount_captured:1000,amount_refunded:200,currency:'usd',created:1791000000,customer:'cus_private'}]})
  if(path==='/v1/refunds')return Response.json({object:'list',url:path,has_more:false,data:[{object:'refund',livemode:false,id:'re_one',charge:'ch_one',status:'succeeded',amount:200,currency:'usd',created:1791000100}]})
  return Response.json({object:'list',url:path,has_more:false,data:[]})
}
const config:StripeConnectionConfig={provider,installLink:'https://marketplace.stripe.com/oauth/v2/authorize?client_id=ca_fixture',keyVersion:'v1',keyMaterial:new Uint8Array(32).fill(8),fetcher}
const squareProvider={environment:'sandbox' as const,clientId:'sandbox-example',clientSecret:'secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/square/callback'}
const squareConfig:SquareConnectionConfig={provider:squareProvider,keyVersion:'v1',keyMaterial:new Uint8Array(32).fill(4),fetcher:async input=>{
  const path=new URL(String(input)).pathname
  if(path==='/oauth2/token')return Response.json({access_token:'access',refresh_token:'refresh',merchant_id:'merchant',expires_at:'2030-01-01T00:00:00Z',token_type:'bearer'})
  if(path==='/oauth2/token/status')return Response.json({client_id:squareProvider.clientId,merchant_id:'merchant',expires_at:'2030-01-01T00:00:00Z',scopes:['PAYMENTS_READ','MERCHANT_PROFILE_READ']})
  if(path==='/v2/locations')return Response.json({locations:[{id:'location',name:'Main',status:'ACTIVE'}]})
  if(path==='/v2/payments')return Response.json({payments:[{id:'payment',status:'COMPLETED',amount_money:{amount:800,currency:'USD'},total_money:{amount:800,currency:'USD'},refunded_money:{amount:0,currency:'USD'},created_at:'2026-09-01T00:00:00Z',updated_at:'2026-09-02T00:00:00Z'}]})
  return Response.json({refunds:[]})
}}

it('returns review candidates only to the owner without exposing tokens or customer identifiers',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal,other=(await issueSession(f.ctx,{accountId:'d',method:'password'},'desktop')).principal
  const state=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  await finishStripeConnection(f.ctx,state,'code',config)
  await expect(previewStripeTransactions(f.ctx,other,'org-a',config)).rejects.toMatchObject({code:'not_found'})
  const result=await previewStripeTransactions(f.ctx,owner,'org-a',config)
  expect(result).toMatchObject({unlinkedRefundCount:0,unlinkedDisputeCount:0,payments:[{id:'ch_one',netAmount:800,refundConsistency:'matched',donorMatch:'needs_review'}]})
  expect(JSON.stringify(result)).not.toContain('secret-')
  expect(JSON.stringify(result)).not.toContain('cus_private')
  expect(await f.execute('SELECT count(*) AS n FROM giving_records').first('n')).toBe(0)
})

it('withholds results if the session is revoked while Stripe is being read',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const state=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  await finishStripeConnection(f.ctx,state,'code',config)
  const revoked={...config,fetcher:async(input:RequestInfo|URL,init?:RequestInit)=>{if(new URL(String(input)).pathname==='/v1/charges')await f.execute('UPDATE sessions SET revoked_at=? WHERE id=?',f.ctx.clock.now(),owner.sessionId).run();return fetcher(input,init)}}
  await expect(previewStripeTransactions(f.ctx,owner,'org-a',revoked)).rejects.toMatchObject({code:'not_found'})
})

it('matches an eligible reviewed charge without duplication and keeps unlink retries safe',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal,other=(await issueSession(f.ctx,{accountId:'d',method:'password'},'desktop')).principal
  const state=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  await finishStripeConnection(f.ctx,state,'code',config)
  const gift=await createGivingRecord({...f.ctx,principal:owner,idempotencyKey:'stripe-gift-key-123'},{organizationId:'org-a',supporter:'Reviewed donor',fund:'Pantry',amountCents:800,date:'2026-09-01',status:'received',intervalCount:null,intervalUnit:null})
  const wrong=await createGivingRecord({...f.ctx,principal:owner,idempotencyKey:'stripe-gift-key-124'},{organizationId:'org-a',supporter:'Other donor',fund:'Pantry',amountCents:700,date:'2026-09-01',status:'received',intervalCount:null,intervalUnit:null})
  await expect(linkStripePayment(f.ctx,other,'org-a','ch_one',gift.id,'stripe-other-key-01',config)).rejects.toThrow()
  await expect(linkStripePayment(f.ctx,owner,'org-a','ch_one',wrong.id,'stripe-wrong-key-01',config)).rejects.toMatchObject({code:'conflict'})
  expect(await linkStripePayment(f.ctx,owner,'org-a','ch_one',gift.id,'stripe-match-key-01',config)).toEqual({recordId:gift.id})
  const match=(await previewStripeTransactions(f.ctx,owner,'org-a',config)).payments[0].match!
  expect(match).toEqual({linkId:expect.any(String),recordId:gift.id,needsReview:false})
  expect((await listGivingRecords(f.ctx,owner,'org-a')).records).toContainEqual(expect.objectContaining({id:gift.id,stripeCheckedThrough:expect.any(Number)}))
  const dispute={...config,fetcher:async(input:RequestInfo|URL)=>new URL(String(input)).pathname==='/v1/disputes'?Response.json({object:'list',url:'/v1/disputes',has_more:false,data:[{object:'dispute',livemode:false,id:'du_one',charge:'ch_one',status:'needs_response',amount:800,currency:'usd',created:1791000200}]}):fetcher(input)}
  expect((await previewStripeTransactions(f.ctx,owner,'org-a',dispute)).payments[0].match?.needsReview).toBe(true)
  await unlinkStripePayment(f.ctx,owner,'org-a','ch_one',match.linkId)
  expect(await linkStripePayment(f.ctx,owner,'org-a','ch_one',gift.id,'stripe-match-key-01',config)).toEqual({recordId:gift.id})
  expect((await previewStripeTransactions(f.ctx,owner,'org-a',config)).payments[0].match).toBeNull()
  expect(await linkStripePayment(f.ctx,owner,'org-a','ch_one',gift.id,'stripe-match-key-02',config)).toEqual({recordId:gift.id})
  await expect(unlinkStripePayment(f.ctx,owner,'org-a','ch_one',match.linkId)).rejects.toMatchObject({code:'conflict'})
})

it('prevents the same gift from being matched to Stripe and Square',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const stripe=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  const square=new URL((await beginSquareConnection(f.ctx,owner,'org-a',squareConfig)).url).searchParams.get('state')!
  await finishStripeConnection(f.ctx,stripe,'code',config);await finishSquareConnection(f.ctx,square,'code',squareConfig)
  const gift=await createGivingRecord({...f.ctx,principal:owner,idempotencyKey:'shared-gift-key-123'},{organizationId:'org-a',supporter:'Reviewed donor',fund:'Pantry',amountCents:800,date:'2026-09-01',status:'received',intervalCount:null,intervalUnit:null})
  await linkStripePayment(f.ctx,owner,'org-a','ch_one',gift.id,'stripe-match-key-03',config)
  await expect(linkSquarePayment(f.ctx,owner,'org-a','payment',gift.id,'square-match-key-03',squareConfig)).rejects.toMatchObject({code:'conflict'})
  const old=(await previewStripeTransactions(f.ctx,owner,'org-a',config)).payments[0].match!
  await unlinkStripePayment(f.ctx,owner,'org-a','ch_one',old.linkId)
  await linkSquarePayment(f.ctx,owner,'org-a','payment',gift.id,'square-match-key-04',squareConfig)
  await expect(linkStripePayment(f.ctx,owner,'org-a','ch_one',gift.id,'stripe-match-key-04',config)).rejects.toMatchObject({code:'conflict'})
})

it('requires a request key and the reviewed link identifier over the native route',async()=>{
  const f=await databaseFixture(),session=await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop'),owner=session.principal
  const state=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  await finishStripeConnection(f.ctx,state,'code',config)
  const gift=await createGivingRecord({...f.ctx,principal:owner,idempotencyKey:'route-gift-key-1234'},{organizationId:'org-a',supporter:'Donor',fund:'Pantry',amountCents:800,date:'2026-09-01',status:'received',intervalCount:null,intervalUnit:null})
  const post=(action:string,body:object,key?:string)=>new Request(`http://localhost:4173/api/v1/organizations/org-a/giving/connections/stripe/${action}`,{method:'POST',headers:{Authorization:`Bearer ${session.token}`,'Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{})},body:JSON.stringify(body)})
  expect((await handleStripeRequest(f.ctx,post('link',{chargeId:'ch_one',recordId:gift.id}),'desktop',config)).status).toBe(400)
  expect((await handleStripeRequest(f.ctx,post('link',{chargeId:'ch_one',recordId:gift.id},'route-match-key-001'),'desktop',config)).status).toBe(200)
  const match=(await previewStripeTransactions(f.ctx,owner,'org-a',config)).payments[0].match!
  expect((await handleStripeRequest(f.ctx,post('unlink',{chargeId:'ch_one',linkId:match.linkId}),'desktop',config)).status).toBe(200)
  expect((await handleStripeRequest(f.ctx,post('unlink',{chargeId:'ch_one',linkId:match.linkId}),'desktop',config)).status).toBe(409)
})
