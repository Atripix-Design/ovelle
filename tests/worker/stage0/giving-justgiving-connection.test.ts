import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { beginJustGivingConnection, finishJustGivingConnection, retireJustGivingConnection, justGivingConnectionStatus, type JustGivingConnectionConfig } from '../../../src/cloudflare/stage0/giving/justgiving-connection'
import { currentJustGivingCredential } from '../../../src/cloudflare/stage0/giving/justgiving-credentials'
import { openJustGivingToken } from '../../../src/cloudflare/stage0/giving/justgiving-vault'

const key=new Uint8Array(32).fill(9)
const provider={clientId:'fixture-app',clientSecret:'server-secret',subscriptionKey:'subscription-secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/justgiving/callback',realm:'staging' as const,host:'development' as const}
const response={access_token:'access',refresh_token:'refresh',user_id:'user',environment_id:'charity',token_type:'Bearer',expires_in:3600}
const config:JustGivingConnectionConfig={provider,keyVersion:'v1',keyMaterial:key,fetcher:async()=>Response.json(response)}

it('retires an authorization only for its owner and reconnects without erasing history',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal,other=(await issueSession(f.ctx,{accountId:'d',method:'password'},'desktop')).principal
  const state=new URL((await beginJustGivingConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  const stale=new URL((await beginJustGivingConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  expect(await finishJustGivingConnection(f.ctx,state,'code',config)).toBe('authorization_saved')
  const digest=(await f.execute('SELECT state_digest FROM giving_justgiving_connections').first<string>('state_digest'))!
  await expect(retireJustGivingConnection(f.ctx,other,'org-a',digest)).rejects.toThrow()
  await f.execute("INSERT INTO giving_justgiving_refreshes(state_digest,base_version,status,actor_account_id,session_id,started_at) VALUES(?,0,'claimed',?,?,?)",digest,owner.accountId,owner.sessionId,f.ctx.clock.now()).run()
  await expect(retireJustGivingConnection(f.ctx,owner,'org-a',digest)).rejects.toMatchObject({code:'conflict'})
  await f.execute("UPDATE giving_justgiving_refreshes SET status='unknown',finished_at=? WHERE state_digest=?",f.ctx.clock.now(),digest).run()
  await retireJustGivingConnection(f.ctx,owner,'org-a',digest)
  await expect(finishJustGivingConnection(f.ctx,stale,'old-code',config)).rejects.toMatchObject({code:'conflict'})
  expect(await justGivingConnectionStatus(f.ctx,owner,'org-a')).toEqual({authorization:'not_authorized'})
  await expect(currentJustGivingCredential(f.ctx,owner,'org-a',config)).rejects.toMatchObject({code:'not_found'})
  const next=new URL((await beginJustGivingConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  expect(await finishJustGivingConnection(f.ctx,next,'new-code',config)).toBe('authorization_saved')
  await expect(retireJustGivingConnection(f.ctx,owner,'org-a',digest)).rejects.toMatchObject({code:'not_found'})
  expect(await f.execute('SELECT count(*) AS n FROM giving_justgiving_connections').first('n')).toBe(2)
  expect(await f.execute('SELECT count(*) AS n FROM giving_justgiving_retirements').first('n')).toBe(1)
})

it('retains an in-flight old callback for review after retirement',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const first=new URL((await beginJustGivingConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  const pending=new URL((await beginJustGivingConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  expect(await finishJustGivingConnection(f.ctx,first,'code',config)).toBe('authorization_saved')
  const digest=(await justGivingConnectionStatus(f.ctx,owner,'org-a')).authorizationId!
  const during={...config,fetcher:async()=>{await retireJustGivingConnection(f.ctx,owner,'org-a',digest);return Response.json(response)}}
  expect(await finishJustGivingConnection(f.ctx,pending,'code',during)).toBe('review_required')
  expect(await justGivingConnectionStatus(f.ctx,owner,'org-a')).toEqual({authorization:'not_authorized'})
  expect(await f.execute("SELECT count(*) AS n FROM giving_justgiving_attempts WHERE status='exchanged'").first('n')).toBe(1)
})

it('binds one-use consent to an owner and encrypts user and charity credentials',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal,other=(await issueSession(f.ctx,{accountId:'d',method:'password'},'desktop')).principal
  await expect(beginJustGivingConnection(f.ctx,other,'org-a',config)).rejects.toMatchObject({code:'conflict'})
  const url=new URL((await beginJustGivingConnection(f.ctx,owner,'org-a',config)).url),state=url.searchParams.get('state')!
  expect(url.origin).toBe('https://app.blackbaud.com');expect(url.href).not.toContain(provider.clientSecret);expect(url.href).not.toContain(provider.subscriptionKey)
  expect(await finishJustGivingConnection(f.ctx,state,'code',config)).toBe('authorization_saved')
  const row=await f.execute('SELECT ciphertext FROM giving_justgiving_attempts').first<{ciphertext:string}>()
  expect(row!.ciphertext).not.toContain('refresh')
  expect(await openJustGivingToken(row!.ciphertext,key,{organizationId:'org-a',userId:'user',environmentId:'charity',realm:'staging',keyVersion:'v1'})).toEqual({accessToken:'access',refreshToken:'refresh',userId:'user',environmentId:'charity',expiresIn:3600})
  await expect(openJustGivingToken(row!.ciphertext,key,{organizationId:'org-a',userId:'other',environmentId:'charity',realm:'staging',keyVersion:'v1'})).rejects.toThrow('JustGiving token unavailable')
  await expect(finishJustGivingConnection(f.ctx,state,'code',config)).rejects.toMatchObject({code:'not_found'})
})

it('claims each callback once and never attaches one charity to two organizations',async()=>{
  const f=await databaseFixture(),a=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal,b=(await issueSession(f.ctx,{accountId:'b',method:'password'},'desktop')).principal
  const state=new URL((await beginJustGivingConnection(f.ctx,a,'org-a',config)).url).searchParams.get('state')!
  let calls=0
  const slow={...config,fetcher:async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,20));return Response.json(response)}}
  const results=await Promise.allSettled([finishJustGivingConnection(f.ctx,state,'code',slow),finishJustGivingConnection(f.ctx,state,'code',slow)])
  expect(results.filter(value=>value.status==='fulfilled')).toHaveLength(1);expect(calls).toBe(1)
  const second=new URL((await beginJustGivingConnection(f.ctx,b,'org-b',config)).url).searchParams.get('state')!
  expect(await finishJustGivingConnection(f.ctx,second,'code',config)).toBe('review_required')
  expect(await f.execute('SELECT count(*) AS n FROM giving_justgiving_connections').first('n')).toBe(1)
})

it('retains encrypted escrow without linking after owner authority is revoked during exchange',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const state=new URL((await beginJustGivingConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  const revoked={...config,fetcher:async()=>{await f.execute('UPDATE sessions SET revoked_at=? WHERE id=?',f.ctx.clock.now(),owner.sessionId).run();return Response.json(response)}}
  expect(await finishJustGivingConnection(f.ctx,state,'code',revoked)).toBe('review_required')
  expect(await f.execute('SELECT status FROM giving_justgiving_attempts').first('status')).toBe('exchanged')
  expect(await f.execute('SELECT count(*) AS n FROM giving_justgiving_connections').first('n')).toBe(0)
})


it('allows JustGiving removal after an abandoned refresh while rejecting a late token',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const state=new URL((await beginJustGivingConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  expect(await finishJustGivingConnection(f.ctx,state,'code',config)).toBe('authorization_saved')
  const id=(await justGivingConnectionStatus(f.ctx,owner,'org-a')).authorizationId!
  await f.execute("INSERT INTO giving_justgiving_refreshes(state_digest,base_version,status,actor_account_id,session_id,started_at) VALUES(?,0,'claimed',?,?,?)",id,owner.accountId,owner.sessionId,f.ctx.clock.now()).run()
  expect((await justGivingConnectionStatus(f.ctx,owner,'org-a')).authorization).toBe('refreshing')
  await expect(retireJustGivingConnection(f.ctx,owner,'org-a',id)).rejects.toMatchObject({code:'conflict'})
  f.advance(10*60_000)
  expect((await justGivingConnectionStatus(f.ctx,owner,'org-a')).authorization).toBe('attention_required')
  await retireJustGivingConnection(f.ctx,owner,'org-a',id)
  expect(await f.execute('SELECT status FROM giving_justgiving_refreshes WHERE state_digest=?',id).first('status')).toBe('unknown')
  expect((await justGivingConnectionStatus(f.ctx,owner,'org-a')).authorization).toBe('not_authorized')
  await expect(f.execute("INSERT INTO giving_justgiving_token_versions(state_digest,version,key_version,ciphertext,created_at) VALUES(?,1,'v1','late',?)",id,f.ctx.clock.now()).run()).rejects.toThrow()
})
