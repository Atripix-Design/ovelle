import { expect, it } from 'vitest'
import { justGivingAuthorizationUrl, justGivingExchangeCode, justGivingRefreshToken, type JustGivingConfig } from '../../../src/cloudflare/stage0/giving/justgiving'

const config:JustGivingConfig={clientId:'fixture-app',clientSecret:'server-secret',subscriptionKey:'subscription-secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/justgiving/callback',realm:'staging',host:'development'}
const token={access_token:'access',refresh_token:'refresh-next',user_id:'user',environment_id:'charity',token_type:'Bearer',expires_in:3600}

it('uses the documented authorization endpoint without exposing server secrets',()=>{
  const url=new URL(justGivingAuthorizationUrl(config,'s'.repeat(43)))
  expect(url.origin).toBe('https://app.blackbaud.com');expect(url.pathname).toBe('/oauth/authorize')
  expect(Object.fromEntries(url.searchParams)).toEqual({client_id:'fixture-app',redirect_uri:config.redirectUri,response_type:'code',state:'s'.repeat(43)})
  expect(url.href).not.toContain(config.clientSecret);expect(url.href).not.toContain(config.subscriptionKey)
  expect(()=>justGivingAuthorizationUrl({...config,redirectUri:'https://evil.example/callback'},'s'.repeat(43))).toThrow('configuration')
  expect(()=>justGivingAuthorizationUrl({...config,host:'production'},'s'.repeat(43))).toThrow('configuration')
})

it('exchanges and rotates tokens for the same user and charity through the fixed endpoint',async()=>{
  let url='',init:RequestInit|undefined
  const fetcher:typeof fetch=async(input,options)=>{url=String(input);init=options;return Response.json(token)}
  expect(await justGivingExchangeCode(config,'code',fetcher)).toEqual({accessToken:'access',refreshToken:'refresh-next',userId:'user',environmentId:'charity',expiresIn:3600})
  expect(url).toBe('https://oauth2.sky.blackbaud.com/token')
  expect((init?.headers as Record<string,string>).Authorization).toBe(`Basic ${btoa('fixture-app:server-secret')}`)
  expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({grant_type:'authorization_code',code:'code',redirect_uri:config.redirectUri})
  expect((await justGivingRefreshToken(config,'old','user','charity',fetcher)).refreshToken).toBe('refresh-next')
  await expect(justGivingRefreshToken(config,'refresh-next','user','charity',fetcher)).rejects.toMatchObject({kind:'invalid_response'})
  await expect(justGivingRefreshToken(config,'old','other','charity',fetcher)).rejects.toMatchObject({kind:'invalid_response'})
  await expect(justGivingExchangeCode(config,'code',async()=>new Response('{}',{status:429,headers:{'Retry-After':'30'}}))).rejects.toMatchObject({kind:'rate_limited',retryAfterSeconds:30})
})
