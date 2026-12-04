import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { handleStripeRequest } from '../../../src/cloudflare/stage0/giving/stripe-routes'
import { stripeRuntime } from '../../../src/cloudflare/stage0/giving/stripe-runtime'
import type { StripeConnectionConfig } from '../../../src/cloudflare/stage0/giving/stripe-connection'

const provider={clientId:'ca_fixture',developerKey:'rk_test_fixture',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/stripe/callback',livemode:false}
const config:StripeConnectionConfig={provider,installLink:'https://marketplace.stripe.com/oauth/v2/authorize?client_id=ca_fixture',keyVersion:'v1',keyMaterial:new Uint8Array(32).fill(8),fetcher:async()=>Response.json({access_token:'access',refresh_token:'refresh',stripe_user_id:'acct_fixture',scope:'stripe_apps',token_type:'bearer',livemode:false})}
const origin='http://localhost:4173',base='/api/v1/organizations/org-a/giving/connections/stripe',callback='/api/v1/giving/connections/stripe/callback'

it('requires an owner, protects callback state, and does not claim data import',async()=>{
  const f=await databaseFixture(),owner=await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop'),other=await issueSession(f.ctx,{accountId:'d',method:'password'},'desktop')
  const start=(token:string)=>new Request(origin+base+'/start',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:'{}'})
  const status=()=>new Request(origin+base+'/status',{headers:{Authorization:`Bearer ${owner.token}`}})
  expect(await (await handleStripeRequest(f.ctx,status(),'desktop',config)).json()).toEqual({authorization:'not_authorized'})
  expect((await handleStripeRequest(f.ctx,start(other.token),'desktop',config)).status).toBe(409)
  const response=await handleStripeRequest(f.ctx,start(owner.token),'desktop',config),state=new URL((await response.json() as {url:string}).url).searchParams.get('state')!
  const returned=await handleStripeRequest(f.ctx,new Request(`${origin}${callback}?code=secret-code&state=${state}`),'browser',config)
  expect(returned.status).toBe(200);expect(returned.headers.get('referrer-policy')).toBe('no-referrer')
  const html=await returned.text();expect(html).toContain('Importing donations is not yet available');expect(html).not.toContain('secret-code');expect(html).not.toContain(state)
  const connected=await (await handleStripeRequest(f.ctx,status(),'desktop',config)).json() as {authorization:string;authorizationId:string};expect(connected.authorization).toBe('authorization_saved')
  expect((await handleStripeRequest(f.ctx,new Request(`${origin}${callback}?code=a&code=b&state=${state}`),'browser',config)).status).toBe(400)
  const retire=(confirmed:boolean)=>new Request(origin+base+'/retire',{method:'POST',headers:{Authorization:`Bearer ${owner.token}`,'Content-Type':'application/json'},body:JSON.stringify({confirmedRemovedInStripe:confirmed,authorizationId:connected.authorizationId})})
  expect((await handleStripeRequest(f.ctx,retire(false),'desktop',config)).status).toBe(400)
  expect(await (await handleStripeRequest(f.ctx,retire(true),'desktop',config)).json()).toEqual({retired:true})
  expect(await (await handleStripeRequest(f.ctx,status(),'desktop',config)).json()).toEqual({authorization:'not_authorized'})
})

it('requires an explicit complete development registration and separate vault key',()=>{
  const key=btoa(String.fromCharCode(...new Uint8Array(32).fill(8))).replaceAll('=','').replaceAll('+','-').replaceAll('/','_')
  const bindings={APP_ENV:'development',GIVING_STRIPE_ENABLED:'true',GIVING_STRIPE_CLIENT_ID:'ca_fixture',GIVING_STRIPE_DEVELOPER_KEY:'rk_test_fixture',GIVING_STRIPE_INSTALL_LINK:config.installLink,GIVING_STRIPE_VAULT_KEY:key,GIVING_STRIPE_KEY_VERSION:'v1'}
  expect(stripeRuntime({APP_ENV:'development'},'development')).toBeUndefined()
  expect(stripeRuntime(bindings,'development')?.provider).toEqual(provider)
  expect(()=>stripeRuntime({...bindings,GIVING_SQUARE_VAULT_KEY:key},'development')).toThrow('configuration')
  expect(()=>stripeRuntime({...bindings,APP_ENV:'production'},'development')).toThrow('configuration')
  expect(()=>stripeRuntime({...bindings,GIVING_STRIPE_INSTALL_LINK:'https://evil.example/'},'development')).toThrow('configuration')
  const live={...bindings,APP_ENV:'production',GIVING_STRIPE_DEVELOPER_KEY:'rk_live_fixture'}
  expect(stripeRuntime(live,'production')?.provider).toEqual({...provider,developerKey:'rk_live_fixture',redirectUri:'https://ovelle.org/api/v1/giving/connections/stripe/callback',livemode:true})
  expect(()=>stripeRuntime({...live,GIVING_STRIPE_DEVELOPER_KEY:'rk_test_fixture'},'production')).toThrow('configuration')
  expect(()=>stripeRuntime({...bindings,GIVING_STRIPE_DEVELOPER_KEY:'rk_live_fixture'},'development')).toThrow('configuration')
  expect(()=>stripeRuntime({...live,GIVING_STRIPE_INSTALL_LINK:`${config.installLink}&redirect_uri=${encodeURIComponent(provider.redirectUri)}`},'production')).toThrow('configuration')
})
