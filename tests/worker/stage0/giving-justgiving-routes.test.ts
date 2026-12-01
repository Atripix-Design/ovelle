import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { handleJustGivingRequest } from '../../../src/cloudflare/stage0/giving/justgiving-routes'
import { developmentJustGivingRuntime } from '../../../src/cloudflare/stage0/giving/justgiving-runtime'
import type { JustGivingConnectionConfig } from '../../../src/cloudflare/stage0/giving/justgiving-connection'

const provider={clientId:'fixture-app',clientSecret:'server-secret',subscriptionKey:'subscription-secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/justgiving/callback',realm:'staging' as const,host:'development' as const}
const config:JustGivingConnectionConfig={provider,keyVersion:'v1',keyMaterial:new Uint8Array(32).fill(9),fetcher:async()=>Response.json({access_token:'access',refresh_token:'refresh',user_id:'user',environment_id:'charity',token_type:'Bearer',expires_in:3600})}
const origin='http://localhost:4173',base='/api/v1/organizations/org-a/giving/connections/justgiving',callback='/api/v1/giving/connections/justgiving/callback'

it('uses owner-bound state and does not claim donation data access after authorization',async()=>{
  const f=await databaseFixture(),owner=await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop'),other=await issueSession(f.ctx,{accountId:'d',method:'password'},'desktop')
  const start=(token:string)=>new Request(origin+base+'/start',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:'{}'})
  const status=()=>new Request(origin+base+'/status',{headers:{Authorization:`Bearer ${owner.token}`}})
  expect(await (await handleJustGivingRequest(f.ctx,status(),'desktop',config)).json()).toEqual({authorization:'not_authorized'})
  expect((await handleJustGivingRequest(f.ctx,start(other.token),'desktop',config)).status).toBe(409)
  const response=await handleJustGivingRequest(f.ctx,start(owner.token),'desktop',config),state=new URL((await response.json() as {url:string}).url).searchParams.get('state')!
  const denied=new URL(origin+callback);denied.searchParams.set('state',state);denied.searchParams.set('error','access_denied');denied.searchParams.set('error_message','<script>provider text</script>')
  const denial=await handleJustGivingRequest(f.ctx,new Request(denied),'browser',config)
  expect(denial.status).toBe(200);const denialHtml=await denial.text();expect(denialHtml).toContain('Authorization was not completed');expect(denialHtml).not.toContain('provider text');expect(denialHtml).not.toContain(state)
  const returned=await handleJustGivingRequest(f.ctx,new Request(`${origin}${callback}?code=secret-code&state=${state}`),'browser',config)
  expect(returned.status).toBe(200);expect(returned.headers.get('referrer-policy')).toBe('no-referrer')
  const html=await returned.text();expect(html).toContain('data has not yet been verified');expect(html).not.toContain('secret-code');expect(html).not.toContain(state)
  const connected=await (await handleJustGivingRequest(f.ctx,status(),'desktop',config)).json() as {authorization:string;authorizationId:string};expect(connected.authorization).toBe('authorization_saved')
  expect((await handleJustGivingRequest(f.ctx,new Request(`${origin}${callback}?code=a&code=b&state=${state}`),'browser',config)).status).toBe(400)
  const retire=(confirmed:boolean)=>new Request(origin+base+'/retire',{method:'POST',headers:{Authorization:`Bearer ${owner.token}`,'Content-Type':'application/json'},body:JSON.stringify({confirmedRemovedInBlackbaud:confirmed,authorizationId:connected.authorizationId})})
  expect((await handleJustGivingRequest(f.ctx,retire(false),'desktop',config)).status).toBe(400)
  expect(await (await handleJustGivingRequest(f.ctx,retire(true),'desktop',config)).json()).toEqual({retired:true})
  expect(await (await handleJustGivingRequest(f.ctx,status(),'desktop',config)).json()).toEqual({authorization:'not_authorized'})
})

it('requires explicit staging configuration and an independent key',()=>{
  const key=btoa(String.fromCharCode(...new Uint8Array(32).fill(9))).replaceAll('=','').replaceAll('+','-').replaceAll('/','_')
  const bindings={APP_ENV:'development',GIVING_JUSTGIVING_ENABLED:'true',GIVING_JUSTGIVING_CLIENT_ID:provider.clientId,GIVING_JUSTGIVING_CLIENT_SECRET:provider.clientSecret,GIVING_JUSTGIVING_SUBSCRIPTION_KEY:provider.subscriptionKey,GIVING_JUSTGIVING_VAULT_KEY:key,GIVING_JUSTGIVING_KEY_VERSION:'v1'}
  expect(developmentJustGivingRuntime({APP_ENV:'development'})).toBeUndefined()
  expect(developmentJustGivingRuntime(bindings)?.provider).toEqual(provider)
  expect(()=>developmentJustGivingRuntime({...bindings,GIVING_STRIPE_VAULT_KEY:key})).toThrow('configuration')
  expect(()=>developmentJustGivingRuntime({...bindings,APP_ENV:'production'})).toThrow('configuration')
})
