import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { beginStripeConnection, finishStripeConnection, type StripeConnectionConfig } from '../../../src/cloudflare/stage0/giving/stripe-connection'
import { currentStripeCredential } from '../../../src/cloudflare/stage0/giving/stripe-credentials'

const provider={clientId:'ca_fixture',developerKey:'rk_test_fixture',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/stripe/callback',livemode:false}
const token={access_token:'access-old',refresh_token:'refresh-old',stripe_user_id:'acct_fixture',scope:'stripe_apps',token_type:'bearer',livemode:false}
const config:StripeConnectionConfig={provider,installLink:'https://marketplace.stripe.com/oauth/v2/authorize?client_id=ca_fixture',keyVersion:'v1',keyMaterial:new Uint8Array(32).fill(8),fetcher:async()=>Response.json(token)}
async function connected() {
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const state=new URL((await beginStripeConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  await finishStripeConnection(f.ctx,state,'code',config)
  f.advance(51*60_000)
  const current=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  return {f,current}
}

it('serializes rotation and stores the new refresh token encrypted',async()=>{
  const {f,current}=await connected();let calls=0
  const rotating={...config,fetcher:async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,20));return Response.json({...token,access_token:'access-new',refresh_token:'refresh-new'})}}
  const results=await Promise.allSettled([currentStripeCredential(f.ctx,current,'org-a',rotating),currentStripeCredential(f.ctx,current,'org-a',rotating)])
  expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1)
  expect(calls).toBe(1)
  expect((await currentStripeCredential(f.ctx,current,'org-a',rotating)).token.refreshToken).toBe('refresh-new')
  expect(await f.execute('SELECT status FROM giving_stripe_refreshes').first('status')).toBe('completed')
  expect(await f.execute('SELECT ciphertext FROM giving_stripe_token_versions').first('ciphertext')).not.toContain('refresh-new')
})

it('never reuses a possibly consumed refresh token after a lost response',async()=>{
  const {f,current}=await connected();let calls=0
  const lost={...config,fetcher:async()=>{calls++;throw new Error('response lost')}}
  await expect(currentStripeCredential(f.ctx,current,'org-a',lost)).rejects.toMatchObject({code:'conflict'})
  await expect(currentStripeCredential(f.ctx,current,'org-a',lost)).rejects.toMatchObject({code:'conflict'})
  expect(await f.execute('SELECT status FROM giving_stripe_refreshes').first('status')).toBe('unknown')
  expect(calls).toBe(1)
})
