import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { beginSquareConnection, finishSquareConnection, revokeSquareConnection, squareConnectionStatus, type SquareConnectionConfig } from '../../../src/cloudflare/stage0/giving/square-connection'
import { currentSquareCredential } from '../../../src/cloudflare/stage0/giving/square-credentials'

const provider={environment:'sandbox' as const,clientId:'sandbox-example',clientSecret:'secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/square/callback'}
const original={access_token:'old-access',refresh_token:'refresh',merchant_id:'merchant',expires_at:'2030-01-01T00:00:00Z',token_type:'bearer'}
const refreshed={...original,access_token:'new-access',expires_at:'2031-01-01T00:00:00Z'}
const status=(expires_at:string)=>Response.json({client_id:provider.clientId,merchant_id:'merchant',expires_at,scopes:['MERCHANT_PROFILE_READ','PAYMENTS_READ']})
const base:SquareConnectionConfig={provider,keyVersion:'v1',keyMaterial:new Uint8Array(32).fill(4),fetcher:async input=>String(input).endsWith('/status')?status(original.expires_at):Response.json(original)}
async function connected() {
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const state=new URL((await beginSquareConnection(f.ctx,owner,'org-a',base)).url).searchParams.get('state')!
  await finishSquareConnection(f.ctx,state,'code',base)
  f.advance(Date.parse('2029-12-31T00:00:00Z')-f.ctx.clock.now())
  const current=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  return {f,current}
}

it('serializes refresh and stores a new encrypted token version',async()=>{
  const {f,current}=await connected();let refreshes=0
  const config={...base,fetcher:async(input:RequestInfo|URL)=>{
    if(String(input).endsWith('/status'))return status(refreshed.expires_at)
    refreshes++;await new Promise(resolve=>setTimeout(resolve,20));return Response.json(refreshed)
  }}
  const results=await Promise.allSettled([currentSquareCredential(f.ctx,current,'org-a',config),currentSquareCredential(f.ctx,current,'org-a',config)])
  expect(results.filter(value=>value.status==='fulfilled')).toHaveLength(1)
  expect(refreshes).toBe(1)
  expect((await currentSquareCredential(f.ctx,current,'org-a',config)).token.accessToken).toBe('new-access')
  const row=await f.execute('SELECT ciphertext FROM giving_square_token_versions').first<{ciphertext:string}>()
  expect(row?.ciphertext).not.toContain('new-access')
  expect(await f.execute('SELECT status FROM giving_square_refreshes').first('status')).toBe('completed')
})

it('blocks further use after an ambiguous refresh and lets an owner revoke the full authorization',async()=>{
  const {f,current}=await connected();let calls=0
  const config={...base,fetcher:async()=>{calls++;throw new Error('response lost')}}
  await expect(currentSquareCredential(f.ctx,current,'org-a',config)).rejects.toMatchObject({code:'conflict'})
  expect(await f.execute('SELECT status FROM giving_square_refreshes').first('status')).toBe('unknown')
  expect(await squareConnectionStatus(f.ctx,current,'org-a')).toMatchObject({authorization:'attention_required'})
  await expect(currentSquareCredential(f.ctx,current,'org-a',config)).rejects.toMatchObject({code:'conflict'})
  expect(calls).toBe(1)
  const revoke={...base,fetcher:async(input:RequestInfo|URL,init?:RequestInit)=>{expect(String(input)).toContain('/oauth2/revoke');expect(JSON.parse(String(init?.body))).toEqual({client_id:provider.clientId,merchant_id:'merchant',revoke_only_access_token:false});return Response.json({success:true})}}
  expect(await revokeSquareConnection(f.ctx,current,'org-a',(await squareConnectionStatus(f.ctx,current,'org-a')).authorizationId!,revoke)).toBe('revoked')
  expect(await squareConnectionStatus(f.ctx,current,'org-a')).toEqual({authorization:'not_authorized'})
})

it('does not revoke while a refresh claim is still in flight',async()=>{
  const {f,current}=await connected()
  const row=await f.execute('SELECT state_digest FROM giving_square_connections').first<{state_digest:string}>()
  await f.execute("INSERT INTO giving_square_refreshes(state_digest,base_version,status,actor_account_id,session_id,started_at) VALUES(?,0,'claimed',?,?,?)",row!.state_digest,current.accountId,current.sessionId,f.ctx.clock.now()).run()
  expect(await squareConnectionStatus(f.ctx,current,'org-a')).toMatchObject({authorization:'refreshing'})
  let called=false
  await expect(revokeSquareConnection(f.ctx,current,'org-a',row!.state_digest,{...base,fetcher:async()=>{called=true;return Response.json({success:true})}})).rejects.toMatchObject({code:'conflict'})
  expect(called).toBe(false)
})
