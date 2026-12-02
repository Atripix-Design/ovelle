import { expect, it } from 'vitest'
import { squareAuthorizationUrl, squareExchangeCode, squareRefreshToken, squareRevokeAuthorization, squareRevokeMerchantAuthorization, squareListPage, squareLocations, type SquareConfig } from '../../../src/cloudflare/stage0/giving/square'

const config:SquareConfig = { environment:'sandbox', clientId:'sandbox-example', clientSecret:'server-secret', redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/square/callback' }
const state = 'abcdefghijklmnopqrstuv0123456789ABCD'
const period = {beginTime:'2026-01-01T00:00:00Z',endTime:'2026-02-01T00:00:00Z',locationId:'location-1'}
const json = (value:unknown,status=200) => new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}})

it('builds a scoped Square authorization URL without secrets and rejects unsafe configuration',()=>{
  const url = new URL(squareAuthorizationUrl(config,state))
  expect(url.origin).toBe('https://connect.squareupsandbox.com')
  expect(url.pathname).toBe('/oauth2/authorize')
  expect(Object.fromEntries(url.searchParams)).toEqual({client_id:'sandbox-example',scope:'MERCHANT_PROFILE_READ PAYMENTS_READ',session:'false',state,redirect_uri:config.redirectUri})
  expect(url.href).not.toContain(config.clientSecret)
  expect(()=>squareAuthorizationUrl({...config,redirectUri:'https://evil.test/api/v1/giving/connections/square/callback'},state)).toThrow('Square configuration')
  expect(()=>squareAuthorizationUrl({...config,environment:'production'},state)).toThrow('Square configuration')
  expect(()=>squareAuthorizationUrl(config,'short')).toThrow('Square configuration')
})

it('exchanges codes through the fixed endpoint and never returns the client secret',async()=>{
  let observed:RequestInit|undefined, url=''
  const fetcher:typeof fetch = async (input,init)=>{url=String(input);observed=init;return json({access_token:'access',refresh_token:'refresh',merchant_id:'merchant',expires_at:'2026-03-01T00:00:00Z',token_type:'bearer'})}
  expect(await squareExchangeCode(config,'code',fetcher)).toEqual({accessToken:'access',refreshToken:'refresh',merchantId:'merchant',expiresAt:'2026-03-01T00:00:00Z'})
  expect(url).toBe('https://connect.squareupsandbox.com/oauth2/token')
  expect(observed?.redirect).toBe('error')
  expect(JSON.parse(String(observed?.body))).toEqual({client_id:config.clientId,client_secret:config.clientSecret,code:'code',grant_type:'authorization_code',redirect_uri:config.redirectUri})
  await expect(squareExchangeCode(config,'code',async()=>json({access_token:'only'}))).rejects.toMatchObject({kind:'invalid_response'})
  await expect(squareExchangeCode(config,'code',async()=>new Response('{}',{status:429,headers:{'retry-after':'30'}}))).rejects.toMatchObject({kind:'rate_limited',retryAfterSeconds:30})
})

it('returns payment and refund candidates with distinct provider IDs and statuses',async()=>{
  const urls:string[]=[]
  const fetcher:typeof fetch=async(input,init)=>{
    urls.push(String(input));expect((init?.headers as Record<string,string>).Authorization).toBe('Bearer access')
    if (String(input).includes('/v2/payments')) return json({payments:[{id:'pay-1',status:'APPROVED',amount_money:{amount:1200,currency:'USD'},tip_money:{amount:50,currency:'USD'},total_money:{amount:1250,currency:'USD'},refunded_money:{amount:250,currency:'USD'},created_at:'2026-01-05T00:00:00Z',updated_at:'2026-01-06T00:00:00Z',customer_id:'customer-1'}],cursor:'next-page'})
    return json({refunds:[{id:'refund-1',payment_id:'pay-1',status:'PENDING',amount_money:{amount:250,currency:'USD'},created_at:'2026-01-06T00:00:00Z',updated_at:'2026-01-07T00:00:00Z'}]})
  }
  expect(await squareListPage(config,'access','payments',period,fetcher)).toEqual({items:[{id:'pay-1',status:'APPROVED',amount:1250,baseAmount:1200,tipAmount:50,reportedRefundedAmount:250,currency:'USD',createdAt:'2026-01-05T00:00:00Z',updatedAt:'2026-01-06T00:00:00Z',customerId:'customer-1'}],cursor:'next-page'})
  expect(await squareListPage(config,'access','refunds',{...period,cursor:'next-page'},fetcher)).toEqual({items:[{id:'refund-1',paymentId:'pay-1',status:'PENDING',amount:250,currency:'USD',createdAt:'2026-01-06T00:00:00Z',updatedAt:'2026-01-07T00:00:00Z'}],cursor:null})
  expect(new URL(urls[1]).searchParams.get('cursor')).toBe('next-page')
  expect(urls.every(value=>!value.includes('access'))).toBe(true)
  await expect(squareListPage(config,'access','payments',period,async()=>json({payments:[{id:'pay',status:'UNKNOWN'}]}))).rejects.toMatchObject({kind:'invalid_response'})
})

it('refreshes only for the expected merchant and keeps secrets out of the URL',async()=>{
  let requestUrl='', body:Record<string,unknown>={}
  const fetcher:typeof fetch=async(input,init)=>{requestUrl=String(input);body=JSON.parse(String(init?.body));return json({access_token:'new-access',refresh_token:'new-refresh',merchant_id:'merchant',expires_at:'2027-01-01T00:00:00Z',token_type:'bearer'})}
  expect(await squareRefreshToken(config,'old-refresh','merchant',fetcher)).toMatchObject({accessToken:'new-access',merchantId:'merchant'})
  expect(requestUrl).toBe('https://connect.squareupsandbox.com/oauth2/token')
  expect(body).toEqual({client_id:config.clientId,client_secret:config.clientSecret,refresh_token:'old-refresh',grant_type:'refresh_token',redirect_uri:config.redirectUri})
  await expect(squareRefreshToken(config,'old-refresh','different-merchant',fetcher)).rejects.toMatchObject({kind:'invalid_response'})
})

it('explicitly revokes the full app authorization and rejects an unconfirmed result',async()=>{
  let requestUrl='', init:RequestInit|undefined
  const fetcher:typeof fetch=async(input,options)=>{requestUrl=String(input);init=options;return json({success:true})}
  await squareRevokeAuthorization(config,'access',fetcher)
  expect(requestUrl).toBe('https://connect.squareupsandbox.com/oauth2/revoke')
  expect((init?.headers as Record<string,string>).Authorization).toBe('Client server-secret')
  expect(JSON.parse(String(init?.body))).toEqual({client_id:config.clientId,access_token:'access',revoke_only_access_token:false})
  await squareRevokeMerchantAuthorization(config,'merchant',fetcher)
  expect(JSON.parse(String(init?.body))).toEqual({client_id:config.clientId,merchant_id:'merchant',revoke_only_access_token:false})
  await expect(squareRevokeAuthorization(config,'access',async()=>json({success:false}))).rejects.toMatchObject({kind:'invalid_response'})
})

it('includes inactive locations and does not silently accept malformed location responses',async()=>{
  const list = await squareLocations(config,'access',async()=>json({locations:[{id:'one',name:'Main',status:'ACTIVE'},{id:'two',name:'Old',status:'INACTIVE'}]}))
  expect(list).toEqual([{id:'one',name:'Main',status:'ACTIVE'},{id:'two',name:'Old',status:'INACTIVE'}])
  await expect(squareLocations(config,'access',async()=>json({locations:[{id:'one',name:'Main',status:'ACTIVE'},{id:'one',name:'Copy',status:'ACTIVE'}]}))).rejects.toMatchObject({kind:'invalid_response'})
})

it('bounds updates independently from creation dates for both feeds',async()=>{
  const urls:string[]=[]
  const fetcher:typeof fetch=async(input)=>{urls.push(String(input));return json({payments:[],refunds:[]})}
  const options={...period,updatedBeginTime:'2026-03-01T00:00:00Z',updatedEndTime:'2026-03-02T00:00:00Z'}
  await squareListPage(config,'access','payments',options,fetcher)
  await squareListPage(config,'access','refunds',options,fetcher)
  for (const value of urls) {
    const params=new URL(value).searchParams
    expect(params.get('begin_time')).toBe(period.beginTime)
    expect(params.get('updated_at_begin_time')).toBe(options.updatedBeginTime)
    expect(params.get('updated_at_end_time')).toBe(options.updatedEndTime)
  }
  await expect(squareListPage(config,'access','payments',{...period,updatedBeginTime:options.updatedBeginTime},fetcher)).rejects.toMatchObject({kind:'configuration'})
  await expect(squareListPage(config,'access','refunds',{...options,updatedEndTime:options.updatedBeginTime},fetcher)).rejects.toMatchObject({kind:'configuration'})
})
