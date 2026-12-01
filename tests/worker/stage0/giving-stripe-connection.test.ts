import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { beginStripeConnection, finishStripeConnection, retireStripeConnection, stripeConnectionStatus, type StripeConnectionConfig } from '../../../src/cloudflare/stage0/giving/stripe-connection'
import { currentStripeCredential } from '../../../src/cloudflare/stage0/giving/stripe-credentials'
import { openStripeToken } from '../../../src/cloudflare/stage0/giving/stripe-vault'

const key=new Uint8Array(32).fill(8)
const provider={clientId:'ca_fixture',developerKey:'rk_test_fixture',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/stripe/callback',livemode:false}
const config:StripeConnectionConfig={provider,installLink:'https://marketplace.stripe.com/oauth/v2/authorize?client_id=ca_fixture',keyVersion:'v1',keyMaterial:key,fetcher:async()=>Response.json({access_token:'access',refresh_token:'refresh',stripe_user_id:'acct_fixture',scope:'stripe_apps',token_type:'bearer',livemode:false})}

it('binds state to an owner and saves credentials encrypted without declaring data connected',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal,other=(await issueSession(f.ctx,{accountId:'d',method:'password'},'desktop')).principal
  await expect(beginStripeConnection(f.ctx,other,'org-a',config)).rejects.toMatchObject({code:'conflict'})
  const started=await beginStripeConnection(f.ctx,owner,'org-a',config),url=new URL(started.url),state=url.searchParams.get('state')!
  expect(url.origin).toBe('https://marketplace.stripe.com')
  expect(url.searchParams.get('redirect_uri')).toBe(provider.redirectUri)
  expect(url.href).not.toContain(provider.developerKey)
  expect(await finishStripeConnection(f.ctx,state,'code',config)).toBe('authorization_saved')
  const row=await f.execute('SELECT ciphertext FROM giving_stripe_attempts').first<{ciphertext:string}>()
  expect(row!.ciphertext).not.toContain('refresh')
  expect(await openStripeToken(row!.ciphertext,key,{organizationId:'org-a',accountId:'acct_fixture',livemode:false,keyVersion:'v1'})).toEqual({accessToken:'access',refreshToken:'refresh',accountId:'acct_fixture',livemode:false})
  await expect(openStripeToken(row!.ciphertext,key,{organizationId:'org-b',accountId:'acct_fixture',livemode:false,keyVersion:'v1'})).rejects.toThrow('Stripe token unavailable')
  await expect(finishStripeConnection(f.ctx,state,'code',config)).rejects.toMatchObject({code:'not_found'})
})

it('retires only an owner authorization, preserves history, and permits a fresh connection',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal,other=(await issueSession(f.ctx,{accountId:'d',method:'password'},'desktop')).principal
  const state=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  const stale=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  expect(await finishStripeConnection(f.ctx,state,'code',config)).toBe('authorization_saved')
  const digest=(await f.execute('SELECT state_digest FROM giving_stripe_connections').first<string>('state_digest'))!
  await expect(retireStripeConnection(f.ctx,other,'org-a',digest)).rejects.toThrow()
  await f.execute("INSERT INTO giving_stripe_refreshes(state_digest,base_version,status,actor_account_id,session_id,started_at) VALUES(?,0,'claimed',?,?,?)",digest,owner.accountId,owner.sessionId,f.ctx.clock.now()).run()
  await expect(retireStripeConnection(f.ctx,owner,'org-a',digest)).rejects.toMatchObject({code:'conflict'})
  await f.execute("UPDATE giving_stripe_refreshes SET status='unknown',finished_at=? WHERE state_digest=?",f.ctx.clock.now(),digest).run()
  await retireStripeConnection(f.ctx,owner,'org-a',digest)
  await expect(finishStripeConnection(f.ctx,stale,'old-code',config)).rejects.toMatchObject({code:'conflict'})
  expect(await stripeConnectionStatus(f.ctx,owner,'org-a')).toEqual({authorization:'not_authorized'})
  await expect(currentStripeCredential(f.ctx,owner,'org-a',config)).rejects.toMatchObject({code:'not_found'})
  expect(await f.execute('SELECT count(*) AS n FROM giving_stripe_connections').first('n')).toBe(1)
  expect(await f.execute('SELECT count(*) AS n FROM giving_stripe_retirements').first('n')).toBe(1)
  const next=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  expect(await finishStripeConnection(f.ctx,next,'new-code',config)).toBe('authorization_saved')
  expect(await stripeConnectionStatus(f.ctx,owner,'org-a')).toMatchObject({authorization:'authorization_saved'})
  await expect(retireStripeConnection(f.ctx,owner,'org-a',digest)).rejects.toMatchObject({code:'not_found'})
  expect(await f.execute('SELECT count(*) AS n FROM giving_stripe_connections').first('n')).toBe(2)
})

it('claims a callback once and retains escrow if the owner loses authority',async()=>{
  const f=await databaseFixture(), owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const state=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  let exchanges=0
  const revoked={...config,fetcher:async()=>{exchanges++;await f.execute('UPDATE sessions SET revoked_at=? WHERE id=?',f.ctx.clock.now(),owner.sessionId).run();return Response.json({access_token:'access',refresh_token:'refresh',stripe_user_id:'acct_fixture',scope:'stripe_apps',token_type:'bearer',livemode:false})}}
  expect(await finishStripeConnection(f.ctx,state,'code',revoked)).toBe('review_required')
  expect(exchanges).toBe(1)
  expect(await f.execute('SELECT status FROM giving_stripe_attempts').first('status')).toBe('exchanged')
  expect(await f.execute('SELECT count(*) AS n FROM giving_stripe_connections').first('n')).toBe(0)
})

it('keeps an in-flight old callback in escrow if its authorization is retired',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const first=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  const pending=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  expect(await finishStripeConnection(f.ctx,first,'code',config)).toBe('authorization_saved')
  const digest=(await stripeConnectionStatus(f.ctx,owner,'org-a')).authorizationId!
  const during={...config,fetcher:async()=>{await retireStripeConnection(f.ctx,owner,'org-a',digest);return Response.json({access_token:'access',refresh_token:'refresh',stripe_user_id:'acct_fixture',scope:'stripe_apps',token_type:'bearer',livemode:false})}}
  expect(await finishStripeConnection(f.ctx,pending,'code',during)).toBe('review_required')
  expect(await stripeConnectionStatus(f.ctx,owner,'org-a')).toEqual({authorization:'not_authorized'})
  expect(await f.execute("SELECT count(*) AS n FROM giving_stripe_attempts WHERE status='exchanged'").first('n')).toBe(1)
})

it('rejects unsafe install links and concurrent or duplicate account authorizations',async()=>{
  const f=await databaseFixture(), a=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal, b=(await issueSession(f.ctx,{accountId:'b',method:'password'},'desktop')).principal
  await expect(beginStripeConnection(f.ctx,a,'org-a',{...config,installLink:'https://evil.example/oauth/v2/authorize?client_id=ca_fixture'})).rejects.toThrow()
  const state=new URL((await beginStripeConnection(f.ctx,a,'org-a',config)).url).searchParams.get('state')!
  let exchanges=0
  const slow={...config,fetcher:async()=>{exchanges++;await new Promise(resolve=>setTimeout(resolve,20));return Response.json({access_token:'access',refresh_token:'refresh',stripe_user_id:'acct_fixture',scope:'stripe_apps',token_type:'bearer',livemode:false})}}
  const result=await Promise.allSettled([finishStripeConnection(f.ctx,state,'code',slow),finishStripeConnection(f.ctx,state,'code',slow)])
  expect(result.filter(item=>item.status==='fulfilled')).toHaveLength(1)
  expect(exchanges).toBe(1)
  const second=new URL((await beginStripeConnection(f.ctx,b,'org-b',config)).url).searchParams.get('state')!
  expect(await finishStripeConnection(f.ctx,second,'code',config)).toBe('review_required')
  expect(await f.execute('SELECT count(*) AS n FROM giving_stripe_connections').first('n')).toBe(1)
})


it('allows Stripe removal after an abandoned refresh while rejecting a late token',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const state=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  expect(await finishStripeConnection(f.ctx,state,'code',config)).toBe('authorization_saved')
  const id=(await stripeConnectionStatus(f.ctx,owner,'org-a')).authorizationId!
  await f.execute("INSERT INTO giving_stripe_refreshes(state_digest,base_version,status,actor_account_id,session_id,started_at) VALUES(?,0,'claimed',?,?,?)",id,owner.accountId,owner.sessionId,f.ctx.clock.now()).run()
  expect((await stripeConnectionStatus(f.ctx,owner,'org-a')).authorization).toBe('refreshing')
  await expect(retireStripeConnection(f.ctx,owner,'org-a',id)).rejects.toMatchObject({code:'conflict'})
  f.advance(10*60_000)
  expect((await stripeConnectionStatus(f.ctx,owner,'org-a')).authorization).toBe('attention_required')
  await retireStripeConnection(f.ctx,owner,'org-a',id)
  expect(await f.execute('SELECT status FROM giving_stripe_refreshes WHERE state_digest=?',id).first('status')).toBe('unknown')
  expect((await stripeConnectionStatus(f.ctx,owner,'org-a')).authorization).toBe('not_authorized')
  await expect(f.execute("INSERT INTO giving_stripe_token_versions(state_digest,version,key_version,ciphertext,created_at) VALUES(?,1,'v1','late',?)",id,f.ctx.clock.now()).run()).rejects.toThrow()
})
