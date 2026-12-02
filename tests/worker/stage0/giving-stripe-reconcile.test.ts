import { expect, it } from 'vitest'
import { reconcileStripeWindow } from '../../../src/cloudflare/stage0/giving/stripe-reconcile'
import type { StripeConfig } from '../../../src/cloudflare/stage0/giving/stripe'

const config:StripeConfig={clientId:'ca_fixture',developerKey:'rk_test_fixture',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/stripe/callback',livemode:false}
const window={createdGte:1,createdLt:1000,maxPages:10}

it('reads every page of charges, refunds and disputes before projecting',async()=>{
  const seen:string[]=[]
  const fetcher:typeof fetch=async input=>{
    const url=new URL(String(input));seen.push(url.pathname+':'+url.searchParams.get('starting_after'))
    if(url.pathname==='/v1/charges')return Response.json({object:'list',url:url.pathname,has_more:!url.searchParams.has('starting_after'),data:[{object:'charge',livemode:false,id:'ch_one',status:'succeeded',paid:true,amount_captured:1000,amount_refunded:200,currency:'usd',created:100,customer:null}]})
    if(url.pathname==='/v1/refunds')return Response.json({object:'list',url:url.pathname,has_more:false,data:[{object:'refund',livemode:false,id:'re_one',charge:'ch_one',status:'succeeded',amount:200,currency:'usd',created:110}]})
    return Response.json({object:'list',url:url.pathname,has_more:false,data:[]})
  }
  const result=await reconcileStripeWindow(config,'access',window,fetcher)
  expect(result).toMatchObject({pages:4,candidates:[{netAmount:800,refundConsistency:'matched',donorMatch:'not_identified'}]})
  expect(seen).toContain('/v1/charges:ch_one')
  expect(seen).toContain('/v1/disputes:null')
})

it('never reports complete coverage when a cursor repeats or the page budget is exhausted',async()=>{
  const fetcher:typeof fetch=async input=>Response.json({object:'list',url:new URL(String(input)).pathname,has_more:true,data:[{object:'charge',livemode:false,id:'ch_one',status:'succeeded',paid:true,amount_captured:1000,amount_refunded:0,currency:'usd',created:100,customer:null}]})
  await expect(reconcileStripeWindow(config,'access',window,fetcher)).rejects.toThrow('cursor repeated')
  await expect(reconcileStripeWindow(config,'access',{...window,maxPages:1},fetcher)).rejects.toThrow('page limit')
})
