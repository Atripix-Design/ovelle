import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { secretDigest } from '../../../src/cloudflare/stage0/auth/secrets'
import { beginSquareConnection, finishSquareConnection, revokeSquareConnection, type SquareConnectionConfig } from '../../../src/cloudflare/stage0/giving/square-connection'
import { openSquareToken } from '../../../src/cloudflare/stage0/giving/square-vault'

const key=new Uint8Array(32).fill(4)
const provider={environment:'sandbox' as const,clientId:'sandbox-example',clientSecret:'secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/square/callback'}
const token={access_token:'access',refresh_token:'refresh',merchant_id:'merchant',expires_at:'2030-01-01T00:00:00Z',token_type:'bearer'}
const response=()=>new Response(JSON.stringify(token),{headers:{'content-type':'application/json'}})
const status=()=>Response.json({client_id:provider.clientId,merchant_id:token.merchant_id,expires_at:token.expires_at,scopes:['PAYMENTS_READ','MERCHANT_PROFILE_READ']})
const config:SquareConnectionConfig={provider,keyVersion:'v1',keyMaterial:key,fetcher:async input=>String(input).endsWith('/status')?status():response()}

it('binds one-use OAuth state to a live owner and encrypts credentials before linking',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'browser')).principal
  const started=await beginSquareConnection(f.ctx,owner,'org-a',config), state=new URL(started.url).searchParams.get('state')!
  const digest=await secretDigest(state)
  expect(await f.execute('SELECT state_digest FROM giving_square_attempts').first('state_digest')).toBe(digest)
  expect(digest).not.toBe(state)
  expect(await finishSquareConnection(f.ctx,state,'code',config)).toBe('connected')
  const row=await f.execute('SELECT a.status,a.ciphertext,a.merchant_id,c.organization_id FROM giving_square_attempts a JOIN giving_square_connections c ON c.state_digest=a.state_digest').first<{status:string;ciphertext:string;merchant_id:string;organization_id:string}>()
  expect(row).toMatchObject({status:'linked',merchant_id:'merchant',organization_id:'org-a'})
  expect(row!.ciphertext).not.toContain('access')
  expect(await openSquareToken(row!.ciphertext,key,{organizationId:'org-a',merchantId:'merchant',environment:'sandbox',keyVersion:'v1'})).toEqual({accessToken:'access',refreshToken:'refresh',merchantId:'merchant',expiresAt:'2030-01-01T00:00:00Z'})
  await expect(finishSquareConnection(f.ctx,state,'code',config)).rejects.toMatchObject({code:'not_found'})
  await expect(beginSquareConnection(f.ctx,owner,'org-a',config)).rejects.toMatchObject({code:'conflict'})
  await expect(f.execute("UPDATE giving_square_attempts SET organization_id='org-b' WHERE state_digest=?",digest).run()).rejects.toThrow()
})

it('rejects non-owner and expired sessions before exchanging an OAuth code',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'browser')).principal, other=(await issueSession(f.ctx,{accountId:'d',method:'password'},'browser')).principal
  await expect(beginSquareConnection(f.ctx,other,'org-a',config)).rejects.toMatchObject({code:'conflict'})
  const {url}=await beginSquareConnection(f.ctx,owner,'org-a',config), state=new URL(url).searchParams.get('state')!
  f.advance(10*60_000)
  let called=false
  await expect(finishSquareConnection(f.ctx,state,'code',{...config,fetcher:async()=>{called=true;return response()}})).rejects.toMatchObject({code:'not_found'})
  expect(called).toBe(false)
})

it('preserves an encrypted escrow and never links if owner authority changes during exchange',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'browser')).principal
  const {url}=await beginSquareConnection(f.ctx,owner,'org-a',config), state=new URL(url).searchParams.get('state')!
  const revoked={...config,fetcher:async(input:RequestInfo|URL)=>{if(String(input).endsWith('/status'))return status();await f.execute('UPDATE sessions SET revoked_at=? WHERE id=?',f.ctx.clock.now(),owner.sessionId).run();return response()}}
  expect(await finishSquareConnection(f.ctx,state,'code',revoked)).toBe('review_required')
  const row=await f.execute('SELECT status,ciphertext FROM giving_square_attempts').first<{status:string;ciphertext:string}>()
  expect(row?.status).toBe('exchanged')
  expect(row?.ciphertext).not.toContain('access')
  expect(await f.execute('SELECT count(*) AS n FROM giving_square_connections').first('n')).toBe(0)
})

it('claims a state at most once under concurrent callbacks',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'browser')).principal
  const {url}=await beginSquareConnection(f.ctx,owner,'org-a',config), state=new URL(url).searchParams.get('state')!
  let exchanges=0
  const guarded={...config,fetcher:async(input:RequestInfo|URL)=>{if(String(input).endsWith('/status'))return status();exchanges++; await new Promise(resolve=>setTimeout(resolve,20)); return response()}}
  const outcomes=await Promise.allSettled([finishSquareConnection(f.ctx,state,'code',guarded),finishSquareConnection(f.ctx,state,'code',guarded)])
  expect(exchanges).toBe(1)
  expect(outcomes.filter(result=>result.status==='fulfilled')).toHaveLength(1)
  expect(await f.execute('SELECT count(*) AS n FROM giving_square_connections').first('n')).toBe(1)
})

it('does not link the same Square merchant to a second organization',async()=>{
  const f=await databaseFixture(), a=(await issueSession(f.ctx,{accountId:'a',method:'password'},'browser')).principal, b=(await issueSession(f.ctx,{accountId:'b',method:'password'},'browser')).principal
  const one=new URL((await beginSquareConnection(f.ctx,a,'org-a',config)).url).searchParams.get('state')!
  expect(await finishSquareConnection(f.ctx,one,'code',config)).toBe('connected')
  const two=new URL((await beginSquareConnection(f.ctx,b,'org-b',config)).url).searchParams.get('state')!
  expect(await finishSquareConnection(f.ctx,two,'code',config)).toBe('review_required')
  expect(await f.execute('SELECT count(*) AS n FROM giving_square_connections').first('n')).toBe(1)
  expect(await f.execute("SELECT status FROM giving_square_attempts WHERE organization_id='org-b'").first('status')).toBe('exchanged')
})

it('escrows the credential without linking if Square does not grant required scopes',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'browser')).principal
  const state=new URL((await beginSquareConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  const limited={...config,fetcher:async(input:RequestInfo|URL)=>String(input).endsWith('/status')?Response.json({client_id:provider.clientId,merchant_id:token.merchant_id,expires_at:token.expires_at,scopes:['PAYMENTS_READ']}):response()}
  expect(await finishSquareConnection(f.ctx,state,'code',limited)).toBe('review_required')
  expect(await f.execute('SELECT count(*) AS n FROM giving_square_connections').first('n')).toBe(0)
  expect(await f.execute('SELECT status FROM giving_square_attempts').first('status')).toBe('exchanged')
})

it('lets an owner revoke once and reconnect while retaining history',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal, other=(await issueSession(f.ctx,{accountId:'d',method:'password'},'desktop')).principal
  const state=new URL((await beginSquareConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  const stale=new URL((await beginSquareConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  expect(await finishSquareConnection(f.ctx,state,'code',config)).toBe('connected')
  const oldId=await secretDigest(state)
  let revocations=0
  const providerConfig={...config,fetcher:async(input:RequestInfo|URL,init?:RequestInit)=>{
    if(String(input).endsWith('/revoke')) { revocations++;expect(JSON.parse(String(init?.body)).revoke_only_access_token).toBe(false);return Response.json({success:true}) }
    return String(input).endsWith('/status')?status():response()
  }}
  await expect(revokeSquareConnection(f.ctx,other,'org-a',oldId,providerConfig)).rejects.toMatchObject({code:'not_found'})
  expect(await revokeSquareConnection(f.ctx,owner,'org-a',oldId,providerConfig)).toBe('revoked')
  await expect(finishSquareConnection(f.ctx,stale,'old-code',providerConfig)).rejects.toMatchObject({code:'conflict'})
  expect(revocations).toBe(1)
  expect(await f.execute('SELECT status FROM giving_square_connections').first('status')).toBe('revoked')
  const state2=new URL((await beginSquareConnection(f.ctx,owner,'org-a',providerConfig)).url).searchParams.get('state')!
  expect(await finishSquareConnection(f.ctx,state2,'new-code',providerConfig)).toBe('connected')
  await expect(revokeSquareConnection(f.ctx,owner,'org-a',oldId,providerConfig)).rejects.toMatchObject({code:'not_found'})
  expect(revocations).toBe(1)
  expect(await f.execute('SELECT count(*) AS n FROM giving_square_connections').first('n')).toBe(2)
})

it('does not attach an old callback which finishes during revocation',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const first=new URL((await beginSquareConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  const pending=new URL((await beginSquareConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  expect(await finishSquareConnection(f.ctx,first,'code',config)).toBe('connected')
  const oldId=await secretDigest(first)
  const during={...config,fetcher:async(input:RequestInfo|URL)=>{
    if(String(input).endsWith('/status'))return status()
    await revokeSquareConnection(f.ctx,owner,'org-a',oldId,{...config,fetcher:async()=>Response.json({success:true})})
    return response()
  }}
  expect(await finishSquareConnection(f.ctx,pending,'code',during)).toBe('review_required')
  expect(await f.execute("SELECT count(*) AS n FROM giving_square_connections WHERE status='active'").first('n')).toBe(0)
  expect(await f.execute("SELECT count(*) AS n FROM giving_square_attempts WHERE status='exchanged'").first('n')).toBe(1)
})

it('keeps a lost revocation response in an unknown state and does not retry',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const state=new URL((await beginSquareConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  expect(await finishSquareConnection(f.ctx,state,'code',config)).toBe('connected')
  let calls=0
  const failed={...config,fetcher:async()=>{calls++;throw new Error('network lost')}}
  expect(await revokeSquareConnection(f.ctx,owner,'org-a',await secretDigest(state),failed)).toBe('unknown')
  expect(await f.execute('SELECT status FROM giving_square_connections').first('status')).toBe('revoking')
  await expect(revokeSquareConnection(f.ctx,owner,'org-a',await secretDigest(state),failed)).rejects.toMatchObject({code:'not_found'})
  await expect(beginSquareConnection(f.ctx,owner,'org-a',config)).rejects.toMatchObject({code:'conflict'})
  expect(calls).toBe(1)
})
