import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { handleSquareRequest } from '../../../src/cloudflare/stage0/giving/square-routes'
import type { SquareConnectionConfig } from '../../../src/cloudflare/stage0/giving/square-connection'

const config:SquareConnectionConfig={provider:{environment:'sandbox',clientId:'sandbox-example',clientSecret:'secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/square/callback'},keyVersion:'v1',keyMaterial:new Uint8Array(32).fill(4),fetcher:async input=>String(input).endsWith('/revoke')?Response.json({success:true}):String(input).endsWith('/status')?Response.json({client_id:'sandbox-example',merchant_id:'merchant',expires_at:'2030-01-01T00:00:00Z',scopes:['PAYMENTS_READ','MERCHANT_PROFILE_READ']}):Response.json({access_token:'access',refresh_token:'refresh',merchant_id:'merchant',expires_at:'2030-01-01T00:00:00Z',token_type:'bearer'})}
const origin='http://localhost:4173'
const start='/api/v1/organizations/org-a/giving/connections/square/start'
const callback='/api/v1/giving/connections/square/callback'

it('authorizes only a live owner and returns a secret-free callback page',async()=>{
  const f=await databaseFixture(), owner=await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop'), other=await issueSession(f.ctx,{accountId:'d',method:'password'},'desktop')
  const request=(token:string)=>new Request(origin+start,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:'{}'})
  const status=()=>new Request(origin+start.replace('/start','/status'),{headers:{Authorization:`Bearer ${owner.token}`}})
  expect(await (await handleSquareRequest(f.ctx,status(),'desktop',config)).json()).toEqual({authorization:'not_authorized'})
  expect((await handleSquareRequest(f.ctx,request(other.token),'desktop',config)).status).toBe(409)
  const response=await handleSquareRequest(f.ctx,request(owner.token),'desktop',config)
  expect(response.status).toBe(200)
  const result=await response.json() as {url:string}, state=new URL(result.url).searchParams.get('state')!
  const returned=await handleSquareRequest(f.ctx,new Request(`${origin}${callback}?code=secret-code&response_type=code&state=${state}`),'browser',config)
  expect(returned.status).toBe(200)
  expect(returned.headers.get('referrer-policy')).toBe('no-referrer')
  const page=await returned.text()
  expect(page).toContain('Importing transactions is not yet available')
  expect(page).not.toContain('secret-code')
  expect(page).not.toContain(state)
  const connected=await (await handleSquareRequest(f.ctx,status(),'desktop',config)).json() as {authorization:string;authorizationId:string};expect(connected.authorization).toBe('authorized')
  expect((await handleSquareRequest(f.ctx,new Request(`${origin}${callback}?code=secret-code&response_type=code&state=${state}`),'browser',config)).status).toBe(400)
  const revoke=(confirmation:unknown)=>new Request(origin+start.replace('/start','/revoke'),{method:'POST',headers:{Authorization:`Bearer ${owner.token}`,'Content-Type':'application/json'},body:JSON.stringify({confirmFullAuthorizationRevocation:confirmation,authorizationId:connected.authorizationId})})
  expect((await handleSquareRequest(f.ctx,revoke(false),'desktop',config)).status).toBe(400)
  const revoked=await handleSquareRequest(f.ctx,revoke(true),'desktop',config)
  expect(await revoked.json()).toEqual({outcome:'revoked'})
  expect(await (await handleSquareRequest(f.ctx,status(),'desktop',config)).json()).toEqual({authorization:'not_authorized'})
})

it('rejects malformed and duplicated callback parameters without exchanging a code',async()=>{
  const f=await databaseFixture(); let calls=0
  const noExchange={...config,fetcher:async()=>{calls++;throw new Error('unexpected')}}
  const response=await handleSquareRequest(f.ctx,new Request(`${origin}${callback}?code=a&code=b&response_type=code&state=state`),'browser',noExchange)
  expect(response.status).toBe(400)
  expect(await response.text()).not.toContain('state=state')
  expect(calls).toBe(0)
})
