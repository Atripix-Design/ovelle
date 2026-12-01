import { expect, it } from 'vitest'
import { payPalTransactionsPage } from '../../../src/cloudflare/stage0/giving/paypal'

const options={start:'2026-10-01T00:00:00Z',end:'2026-10-31T00:00:00Z',page:1,now:Date.parse('2026-11-01T00:00:00Z')}
const item={transaction_info:{transaction_id:'12345678901234567',transaction_event_code:'T0001',transaction_status:'S',transaction_initiation_date:'2026-10-15T12:00:00Z',transaction_updated_date:'2026-10-15T12:01:00Z',transaction_amount:{currency_code:'USD',value:'100.00'},paypal_reference_id:'RELATED',paypal_reference_id_type:'TXN'},payer_info:{email_address:'private@example.test'}}
const result={account_number:'account',page:1,total_pages:1,total_items:2,last_refreshed_datetime:'2026-10-31T00:00:00Z',transaction_details:[item,{...item,transaction_info:{...item.transaction_info,transaction_event_code:'T1107',transaction_amount:{currency_code:'USD',value:'-10.00'}}}]}

it('preserves records sharing an ID and does not expose payer information',async()=>{
  let requested='',authorization=''
  const fetcher:typeof fetch=async(input,init)=>{requested=String(input);authorization=(init?.headers as Record<string,string>).Authorization;return Response.json(result)}
  const page=await payPalTransactionsPage('sandbox','provider-token','account',options,fetcher)
  expect(new URL(requested).origin).toBe('https://api-m.sandbox.paypal.com')
  expect(new URL(requested).searchParams.get('balance_affecting_records_only')).toBe('N')
  expect(authorization).toBe('Bearer provider-token')
  expect(page.transactions).toHaveLength(2);expect(page.transactions[0].id).toBe(page.transactions[1].id)
  expect(page.transactions.map(value=>value.amount)).toEqual(['100.00','-10.00'])
  expect(JSON.stringify(page)).not.toContain('private@example.test')
})

it('fails closed for wrong accounts, incomplete pages and invalid ranges',async()=>{
  let calls=0
  const fetcher:typeof fetch=async()=>{calls++;return Response.json({...result,account_number:'other'})}
  await expect(payPalTransactionsPage('sandbox','provider-token','account',options,fetcher)).rejects.toMatchObject({kind:'invalid_response'})
  await expect(payPalTransactionsPage('sandbox','provider-token','account',{...options,end:'2026-12-01T00:00:00Z'},fetcher)).rejects.toMatchObject({kind:'configuration'})
  expect(calls).toBe(1)
  await expect(payPalTransactionsPage('sandbox','provider-token','account',options,async()=>Response.json({...result,total_pages:0}))).rejects.toMatchObject({kind:'invalid_response'})
  await expect(payPalTransactionsPage('sandbox','provider-token','account',options,async()=>Response.json({...result,transaction_details:[]}))).rejects.toMatchObject({kind:'invalid_response'})
})
