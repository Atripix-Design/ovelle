import { expect, it } from 'vitest'
import { reconcilePayPalWindow } from '../../../src/cloudflare/stage0/giving/paypal-reconcile'

const window={start:'2026-10-01T00:00:00Z',end:'2026-10-31T00:00:00Z',now:Date.parse('2026-11-01T00:00:00Z'),maxPages:10}
const item={transaction_info:{transaction_id:'12345678901234567',transaction_event_code:'T0001',transaction_status:'S',transaction_initiation_date:'2026-10-15T12:00:00Z',transaction_updated_date:'2026-10-15T12:01:00Z',transaction_amount:{currency_code:'USD',value:'100.00'}}}

it('reads every page and flags repeated IDs without merging records',async()=>{
  const pages:number[]=[]
  const fetcher:typeof fetch=async input=>{const page=Number(new URL(String(input)).searchParams.get('page'));pages.push(page);return Response.json({account_number:'account',page,total_pages:2,total_items:2,last_refreshed_datetime:'2026-10-31T00:00:00Z',transaction_details:[page===1?item:{transaction_info:{...item.transaction_info,transaction_event_code:'T1107',transaction_amount:{currency_code:'USD',value:'-10.00'}}}]})}
  const result=await reconcilePayPalWindow('sandbox','token','account',window,fetcher)
  expect(pages).toEqual([1,2]);expect(result.transactions).toHaveLength(2)
  expect(result.transactions.every(item=>item.ambiguousId && item.donorMatch==='not_identified')).toBe(true)
  expect(result.reportingMayLag).toBe(true)
})

it('rejects a page set with changed freshness or a page limit',async()=>{
  const fetcher:typeof fetch=async input=>{const page=Number(new URL(String(input)).searchParams.get('page'));return Response.json({account_number:'account',page,total_pages:2,total_items:2,last_refreshed_datetime:page===1?'2026-10-30T00:00:00Z':'2026-10-31T00:00:00Z',transaction_details:[item]})}
  await expect(reconcilePayPalWindow('sandbox','token','account',window,fetcher)).rejects.toThrow('snapshot changed')
  await expect(reconcilePayPalWindow('sandbox','token','account',{...window,maxPages:1},fetcher)).rejects.toThrow('page limit')
})
