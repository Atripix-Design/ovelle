import { expect, it } from 'vitest'
import { reconcileSquareWindow } from '../../../src/cloudflare/stage0/giving/square-reconcile'
import type { SquareConfig } from '../../../src/cloudflare/stage0/giving/square'

const config:SquareConfig={environment:'sandbox',clientId:'sandbox-example',clientSecret:'secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/square/callback'}
const window={beginTime:'2026-01-01T00:00:00Z',endTime:'2026-03-01T00:00:00Z',maxPages:10}
const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}})

it('reads every location and page before projecting refunds and duplicate payments',async()=>{
  const calls:string[]=[]
  const fetcher:typeof fetch=async input=>{
    const url=new URL(String(input)); calls.push(url.pathname+':'+url.searchParams.get('location_id')+':'+url.searchParams.get('cursor'))
    if(url.pathname==='/v2/locations')return json({locations:[{id:'active',name:'Active',status:'ACTIVE'},{id:'old',name:'Old',status:'INACTIVE'}]})
    if(url.pathname==='/v2/payments' && url.searchParams.get('location_id')==='active')return json({payments:[{id:'payment',status:'COMPLETED',amount_money:{amount:1000,currency:'USD'},total_money:{amount:1000,currency:'USD'},refunded_money:{amount:200,currency:'USD'},created_at:'2026-01-05T00:00:00Z',updated_at:'2026-01-06T00:00:00Z'}],cursor:url.searchParams.has('cursor')?null:'next'})
    if(url.pathname==='/v2/refunds' && url.searchParams.get('location_id')==='active')return json({refunds:[{id:'refund',payment_id:'payment',status:'COMPLETED',amount_money:{amount:200,currency:'USD'},created_at:'2026-02-01T00:00:00Z',updated_at:'2026-02-01T00:00:00Z'}]})
    return json(url.pathname==='/v2/payments'?{payments:[]}:{refunds:[]})
  }
  const result=await reconcileSquareWindow(config,'access',window,fetcher)
  expect(result).toMatchObject({locations:2,pages:5,eventualConsistency:true,candidates:[{netAmount:800,refundConsistency:'matched',donorMatch:'not_provided'}],unlinkedRefunds:[]})
  expect(calls).toContain('/v2/payments:old:null')
  expect(calls).toContain('/v2/refunds:old:null')
})

it('fails closed on repeated cursors, page limits and provider errors',async()=>{
  const fetcher:typeof fetch=async input=>new URL(String(input)).pathname==='/v2/locations'?json({locations:[{id:'one',name:'One',status:'ACTIVE'}]}):json({payments:[],cursor:'same'})
  await expect(reconcileSquareWindow(config,'access',window,fetcher)).rejects.toThrow('cursor repeated')
  await expect(reconcileSquareWindow(config,'access',{...window,maxPages:1},fetcher)).rejects.toThrow('page limit')
  const failure:typeof fetch=async input=>new URL(String(input)).pathname==='/v2/locations'?json({locations:[{id:'one',name:'One',status:'ACTIVE'}]}):new Response('',{status:503})
  await expect(reconcileSquareWindow(config,'access',window,failure)).rejects.toMatchObject({kind:'unavailable'})
})
