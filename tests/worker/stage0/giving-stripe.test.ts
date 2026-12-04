import { expect, it } from 'vitest'
import { stripeAuthorizationUrl, stripeExchangeCode, stripeRefreshToken, stripeListPage, type StripeConfig } from '../../../src/cloudflare/stage0/giving/stripe'

const config:StripeConfig={clientId:'ca_fixture',developerKey:'rk_test_fixture',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/stripe/callback',livemode:false}
const response={access_token:'access',refresh_token:'refresh-next',stripe_user_id:'acct_fixture',scope:'stripe_apps',token_type:'bearer',livemode:false}

it('accepts the Stripe sandbox test link while enforcing its callback and state',()=>{
  const link=`https://marketplace.stripe.com/oauth/v2/chnlink_fixture123/authorize?client_id=ca_fixture&redirect_uri=${encodeURIComponent(config.redirectUri)}`
  const url=new URL(stripeAuthorizationUrl(config,link,'A'.repeat(43)))
  expect(url.pathname).toBe('/oauth/v2/chnlink_fixture123/authorize')
  expect(url.searchParams.get('redirect_uri')).toBe(config.redirectUri)
  expect(url.searchParams.get('state')).toBe('A'.repeat(43))
  for(const bad of [link.replace('dev.ovelle.org','evil.example'),`${link}&state=forged`,`${link}&redirect_uri=${encodeURIComponent(config.redirectUri)}`,link.replace('marketplace.stripe.com','evil.example'),link.replace('chnlink_fixture123','chnlink_fixture%2Fbad')])
    expect(()=>stripeAuthorizationUrl(config,bad,'A'.repeat(43))).toThrow()
  expect(()=>stripeAuthorizationUrl({...config,livemode:true,developerKey:'sk_live_fixture',redirectUri:'https://ovelle.org/api/v1/giving/connections/stripe/callback'},link,'A'.repeat(43))).toThrow()
  const live={...config,livemode:true,developerKey:'rk_live_fixture',redirectUri:'https://ovelle.org/api/v1/giving/connections/stripe/callback'}
  expect(new URL(stripeAuthorizationUrl(live,link.replace(encodeURIComponent(config.redirectUri),encodeURIComponent(live.redirectUri)),'A'.repeat(43))).searchParams.get('redirect_uri')).toBe(live.redirectUri)
})

it('exchanges and rotates Stripe App tokens only on the fixed endpoint',async()=>{
  let endpoint='',init:RequestInit|undefined
  const fetcher:typeof fetch=async(input,options)=>{endpoint=String(input);init=options;return Response.json(response)}
  expect(await stripeExchangeCode(config,'code',fetcher)).toMatchObject({accountId:'acct_fixture',livemode:false})
  expect(endpoint).toBe('https://api.stripe.com/v1/oauth/token')
  expect((init?.headers as Record<string,string>).Authorization).toBe(`Basic ${btoa('rk_test_fixture:')}`)
  expect(new URLSearchParams(String(init?.body)).get('grant_type')).toBe('authorization_code')
  expect((await stripeRefreshToken(config,'refresh-old','acct_fixture',fetcher)).refreshToken).toBe('refresh-next')
  await expect(stripeRefreshToken(config,'refresh-next','acct_fixture',fetcher)).rejects.toMatchObject({kind:'invalid_response'})
  await expect(stripeRefreshToken(config,'refresh-old','acct_other',fetcher)).rejects.toMatchObject({kind:'invalid_response'})
  await expect(stripeExchangeCode({...config,developerKey:'sk_live_wrong'},'code',fetcher)).rejects.toMatchObject({kind:'configuration'})
  await expect(stripeExchangeCode(config,'code',async()=>Response.json({...response,livemode:true}))).rejects.toMatchObject({kind:'invalid_response'})
})

it('reads bounded charge and refund pages without classifying donations',async()=>{
  const urls:string[]=[]
  const fetcher:typeof fetch=async(input,init)=>{
    urls.push(String(input));expect((init?.headers as Record<string,string>).Authorization).toBe('Bearer access')
    if(String(input).includes('/charges'))return Response.json({object:'list',url:'/v1/charges',has_more:true,data:[{object:'charge',livemode:false,id:'ch_one',status:'succeeded',paid:true,amount_captured:1000,amount_refunded:200,currency:'usd',created:100,customer:'cus_one'}]})
    if(String(input).includes('/disputes'))return Response.json({object:'list',url:'/v1/disputes',has_more:false,data:[{object:'dispute',livemode:false,id:'du_one',charge:'ch_one',status:'needs_response',amount:1000,currency:'usd',created:120}]})
    return Response.json({object:'list',url:'/v1/refunds',has_more:false,data:[{object:'refund',livemode:false,id:'re_one',charge:'ch_one',status:'succeeded',amount:200,currency:'usd',created:110}]})
  }
  const options={createdGte:1,createdLt:1000}
  expect(await stripeListPage(config,'access','charges',options,fetcher)).toEqual({items:[{id:'ch_one',status:'succeeded',paid:true,captured:1000,refunded:200,currency:'USD',created:100,customerId:'cus_one'}],next:'ch_one'})
  expect(await stripeListPage(config,'access','refunds',options,fetcher)).toEqual({items:[{id:'re_one',chargeId:'ch_one',status:'succeeded',amount:200,currency:'USD',created:110}],next:null})
  expect(await stripeListPage(config,'access','disputes',options,fetcher)).toEqual({items:[{id:'du_one',chargeId:'ch_one',status:'needs_response',amount:1000,currency:'USD',created:120}],next:null})
  expect(new URL(urls[0]).searchParams.get('created[gte]')).toBe('1')
  await expect(stripeListPage(config,'access','charges',options,async()=>Response.json({object:'list',url:'/v1/charges',has_more:true,data:[]}))).rejects.toMatchObject({kind:'invalid_response'})
})
