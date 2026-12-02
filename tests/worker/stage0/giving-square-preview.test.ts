import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { beginSquareConnection, finishSquareConnection, type SquareConnectionConfig } from '../../../src/cloudflare/stage0/giving/square-connection'
import { previewSquareTransactions } from '../../../src/cloudflare/stage0/giving/square-preview'
import { linkSquarePayment, unlinkSquarePayment } from '../../../src/cloudflare/stage0/giving/square-link'
import { createGivingRecord, listGivingRecords } from '../../../src/cloudflare/stage0/giving/records'

const provider={environment:'sandbox' as const,clientId:'sandbox-example',clientSecret:'secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/square/callback'}
const token={access_token:'access',refresh_token:'refresh',merchant_id:'merchant',expires_at:'2030-01-01T00:00:00Z',token_type:'bearer'}
const status={client_id:provider.clientId,merchant_id:'merchant',expires_at:token.expires_at,scopes:['PAYMENTS_READ','MERCHANT_PROFILE_READ']}
const fetcher:typeof fetch=async input=>{
  const path=new URL(String(input)).pathname
  if(path==='/oauth2/token')return Response.json(token)
  if(path==='/oauth2/token/status')return Response.json(status)
  if(path==='/v2/locations')return Response.json({locations:[{id:'location',name:'Main',status:'ACTIVE'}]})
  if(path==='/v2/payments')return Response.json({payments:[{id:'payment',status:'COMPLETED',amount_money:{amount:1000,currency:'USD'},total_money:{amount:1000,currency:'USD'},refunded_money:{amount:200,currency:'USD'},created_at:'2026-09-01T00:00:00Z',updated_at:'2026-09-02T00:00:00Z',customer_id:'provider-customer'}]})
  return Response.json({refunds:[{id:'refund',payment_id:'payment',status:'COMPLETED',amount_money:{amount:200,currency:'USD'},created_at:'2026-09-02T00:00:00Z',updated_at:'2026-09-02T00:00:00Z'}]})
}
const config:SquareConnectionConfig={provider,keyVersion:'v1',keyMaterial:new Uint8Array(32).fill(4),fetcher}

it('returns reviewed-only payment candidates to the owner, not donor identities or credentials',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal, other=(await issueSession(f.ctx,{accountId:'d',method:'password'},'desktop')).principal
  const state=new URL((await beginSquareConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  expect(await finishSquareConnection(f.ctx,state,'code',config)).toBe('connected')
  await expect(previewSquareTransactions(f.ctx,other,'org-a',config)).rejects.toMatchObject({code:'not_found'})
  const result=await previewSquareTransactions(f.ctx,owner,'org-a',config)
  expect(result).toMatchObject({locations:1,eventualConsistency:true,unlinkedRefundCount:0,payments:[{id:'payment',status:'COMPLETED',amount:1000,netAmount:800,refundConsistency:'matched',donorMatch:'needs_review'}]})
  expect(JSON.stringify(result)).not.toContain('provider-customer')
  expect(JSON.stringify(result)).not.toContain('refresh')
  expect(await f.execute('SELECT count(*) AS n FROM giving_records').first('n')).toBe(0)
})

it('does not release a snapshot if the owner session is revoked during the provider read',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const state=new URL((await beginSquareConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  await finishSquareConnection(f.ctx,state,'code',config)
  const revoked={...config,fetcher:async(input:RequestInfo|URL,init?:RequestInit)=>{if(new URL(String(input)).pathname==='/v2/locations')await f.execute('UPDATE sessions SET revoked_at=? WHERE id=?',f.ctx.clock.now(),owner.sessionId).run();return fetcher(input,init)}}
  await expect(previewSquareTransactions(f.ctx,owner,'org-a',revoked)).rejects.toMatchObject({code:'not_found'})
})

it('matches only an explicitly selected equal-net gift, prevents duplicates and preserves unlink history',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const state=new URL((await beginSquareConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  await finishSquareConnection(f.ctx,state,'code',config)
  const create=(amountCents:number,key:string)=>createGivingRecord({...f.ctx,principal:owner,idempotencyKey:key},{organizationId:'org-a',supporter:'Reviewed donor',fund:'Pantry',amountCents,date:'2026-09-01',status:'received',intervalCount:null,intervalUnit:null})
  const gift=await create(800,'gift-one-key-12345'), wrong=await create(700,'gift-two-key-12345')
  await expect(linkSquarePayment(f.ctx,owner,'org-a','payment',wrong.id,'wrong-match-key-0001',config)).rejects.toMatchObject({code:'conflict'})
  expect(await linkSquarePayment(f.ctx,owner,'org-a','payment',gift.id,'correct-match-key-01',config)).toEqual({recordId:gift.id})
  await expect(linkSquarePayment(f.ctx,owner,'org-a','payment',wrong.id,'correct-match-key-01',config)).rejects.toMatchObject({code:'conflict'})
  expect(await linkSquarePayment(f.ctx,owner,'org-a','payment',gift.id,'existing-match-key-01',config)).toEqual({recordId:gift.id})
  expect((await listGivingRecords(f.ctx,owner,'org-a')).records).toContainEqual(expect.objectContaining({id:gift.id,squareCheckedThrough:new Date(f.ctx.clock.now()).toISOString()}))
  expect(await linkSquarePayment(f.ctx,owner,'org-a','payment',gift.id,'correct-match-key-01',config)).toEqual({recordId:gift.id})
  expect(await linkSquarePayment(f.ctx,owner,'org-a','payment',gift.id,'existing-match-key-01',config)).toEqual({recordId:gift.id})
  const match=(await previewSquareTransactions(f.ctx,owner,'org-a',config)).payments[0].match!
  expect(match).toEqual({linkId:expect.any(String),recordId:gift.id,needsReview:false})
  const changed={...config,fetcher:async(input:RequestInfo|URL,init?:RequestInit)=>{
    const original=await fetcher(input,init), path=new URL(String(input)).pathname
    if(path==='/v2/payments') {const data=await original.json() as {payments:{updated_at:string;refunded_money:{amount:number}}[]};data.payments[0].updated_at='2026-09-03T00:00:00Z';data.payments[0].refunded_money.amount=300;return Response.json(data)}
    if(path==='/v2/refunds') {const data=await original.json() as {refunds:{amount_money:{amount:number}}[]};data.refunds[0].amount_money.amount=300;return Response.json(data)}
    return original
  }}
  expect((await previewSquareTransactions(f.ctx,owner,'org-a',changed)).payments[0].match).toEqual({linkId:match.linkId,recordId:gift.id,needsReview:true})
  await expect(linkSquarePayment(f.ctx,owner,'org-a','payment',wrong.id,'wrong-match-key-0001',config)).rejects.toMatchObject({code:'conflict'})
  expect(await f.execute('SELECT count(*) AS n FROM giving_records').first('n')).toBe(2)
  await unlinkSquarePayment(f.ctx,owner,'org-a','payment',match.linkId)
  expect((await listGivingRecords(f.ctx,owner,'org-a')).records).toContainEqual(expect.objectContaining({id:gift.id,squareCheckedThrough:null}))
  expect(await f.execute('SELECT count(*) AS n FROM giving_square_links WHERE unlinked_at IS NOT NULL').first('n')).toBe(1)
  expect(await linkSquarePayment(f.ctx,owner,'org-a','payment',gift.id,'correct-match-key-01',config)).toEqual({recordId:gift.id})
  expect(await linkSquarePayment(f.ctx,owner,'org-a','payment',gift.id,'existing-match-key-01',config)).toEqual({recordId:gift.id})
  expect(await f.execute('SELECT count(*) AS n FROM giving_square_links').first('n')).toBe(1)
  expect(await linkSquarePayment(f.ctx,owner,'org-a','payment',gift.id,'correct-match-key-02',config)).toEqual({recordId:gift.id})
  await expect(unlinkSquarePayment(f.ctx,owner,'org-a','payment',match.linkId)).rejects.toMatchObject({code:'conflict'})
  expect(await f.execute('SELECT count(*) AS n FROM giving_square_links').first('n')).toBe(2)
})
