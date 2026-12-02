import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { beginJustGivingConnection, finishJustGivingConnection, retireJustGivingConnection, justGivingConnectionStatus, type JustGivingConnectionConfig } from '../../../src/cloudflare/stage0/giving/justgiving-connection'
import { justGivingDonationReport } from '../../../src/cloudflare/stage0/giving/justgiving'
import { previewJustGivingDonations } from '../../../src/cloudflare/stage0/giving/justgiving-preview'
import { handleJustGivingRequest } from '../../../src/cloudflare/stage0/giving/justgiving-routes'

const provider={clientId:'fixture-app',clientSecret:'server-secret',subscriptionKey:'subscription-secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/justgiving/callback',realm:'staging' as const,host:'development' as const}
const report=[{DonationRef:'DON-001',DonationDate:'2023-01-01T12:00:00Z',DonationAuthCurrencyCode:'GBP',DonationAuthAmount:50,TransactionStatus:'Completed',PaymentFrequency:'Single',DonorEmail:'private@example.test'}]
const fetcher:typeof fetch=async(input,init)=>{
  const url=new URL(String(input))
  if(url.hostname==='oauth2.sky.blackbaud.com')return Response.json({access_token:'secret-access',refresh_token:'secret-refresh',user_id:'user',environment_id:'charity',token_type:'Bearer',expires_in:3600})
  expect(url.origin).toBe('https://api.sky.blackbaud.com')
  expect(url.pathname).toMatch(/^\/jg\/data\/v1\/charity\/donations\//)
  const headers=new Headers(init?.headers)
  expect(headers.get('Authorization')).toBe('Bearer secret-access')
  expect(headers.get('Bb-Api-Subscription-Key')).toBe('subscription-secret')
  expect(headers.get('JustGiving-Realm')).toBe('Staging')
  expect(init?.redirect).toBe('error')
  return Response.json(report)
}
const config:JustGivingConnectionConfig={provider,keyVersion:'v1',keyMaterial:new Uint8Array(32).fill(9),fetcher}

it('reads a bounded provider report for the owner without exposing credentials or donor contact details',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal,other=(await issueSession(f.ctx,{accountId:'d',method:'password'},'desktop')).principal
  const state=new URL((await beginJustGivingConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  await finishJustGivingConnection(f.ctx,state,'code',config)
  await expect(previewJustGivingDonations(f.ctx,other,'org-a',config)).rejects.toMatchObject({code:'not_found'})
  const result=await previewJustGivingDonations(f.ctx,owner,'org-a',config)
  expect(result.donations).toEqual([{reference:'DON-001',date:'2023-01-01T12:00:00Z',currency:'GBP',amount:50,status:'Completed',frequency:'Single',duplicateReference:false}])
  expect(JSON.stringify(result)).not.toContain('secret-');expect(JSON.stringify(result)).not.toContain('private@example.test')
  expect(await f.execute('SELECT count(*) AS n FROM giving_records').first('n')).toBe(0)
})

it('withholds a report if its connection is retired while the provider request is in flight',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const state=new URL((await beginJustGivingConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  await finishJustGivingConnection(f.ctx,state,'code',config)
  const id=(await justGivingConnectionStatus(f.ctx,owner,'org-a')).authorizationId!
  const retired={...config,fetcher:async(input:RequestInfo|URL,init?:RequestInit)=>{await retireJustGivingConnection(f.ctx,owner,'org-a',id);return fetcher(input,init)}}
  await expect(previewJustGivingDonations(f.ctx,owner,'org-a',retired)).rejects.toMatchObject({code:'not_found'})
})

it('serves the preview through the owner-authenticated native route',async()=>{
  const f=await databaseFixture(),session=await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')
  const state=new URL((await beginJustGivingConnection(f.ctx,session.principal,'org-a',config)).url).searchParams.get('state')!
  await finishJustGivingConnection(f.ctx,state,'code',config)
  const request=new Request('http://localhost:4173/api/v1/organizations/org-a/giving/connections/justgiving/preview',{headers:{Authorization:`Bearer ${session.token}`}})
  const result=await handleJustGivingRequest(f.ctx,request,'desktop',config)
  expect(result.status).toBe(200);expect(await result.json()).toMatchObject({donations:[{reference:'DON-001',status:'Completed'}]})
})

it('rejects unsafe windows, provider redirects, and unbounded or malformed reports',async()=>{
  const now=Date.now()
  await expect(justGivingDonationReport(provider,'token',{start:now-100*86_400_000,end:now,now},fetcher)).rejects.toMatchObject({kind:'configuration'})
  await expect(justGivingDonationReport(provider,'token',{start:now-1,end:now+1,now},fetcher)).rejects.toMatchObject({kind:'configuration'})
  await expect(justGivingDonationReport(provider,'token',{start:now-1,end:now,now},async()=>new Response(null,{status:302,headers:{Location:'https://evil.example'}}))).rejects.toMatchObject({kind:'unavailable'})
  await expect(justGivingDonationReport(provider,'token',{start:now-1,end:now,now},async()=>new Response(null,{status:403,headers:{'Retry-After':'60'}}))).rejects.toMatchObject({kind:'rate_limited',retryAfterSeconds:60})
  await expect(justGivingDonationReport(provider,'token',{start:now-1,end:now,now},async()=>Response.json({unexpected:'object'}))).rejects.toMatchObject({kind:'invalid_response'})
  await expect(justGivingDonationReport(provider,'token',{start:now-1,end:now,now},async()=>new Response(' '.repeat(2_000_001),{headers:{'Content-Type':'application/json'}}))).rejects.toMatchObject({kind:'invalid_response'})
})
