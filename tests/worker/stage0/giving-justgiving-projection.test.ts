import { expect, it } from 'vitest'
import { projectJustGivingReport } from '../../../src/cloudflare/stage0/giving/justgiving-projection'

it('projects report fields without donor contact details or treating null status as received',()=>{
  const result=projectJustGivingReport([{DonationRef:'123',DonationDate:'2021-10-11',DonationAuthCurrencyCode:'GBP',DonationAuthAmount:20,TransactionStatus:null,PaymentFrequency:'Monthly',DonorFirstName:'Private',DonorEmail:'private@example.test',DonorMessage:'Private text'}])
  expect(result).toEqual([{reference:'123',date:'2021-10-11',currency:'GBP',amount:20,status:null,frequency:'Monthly',duplicateReference:false}])
  expect(JSON.stringify(result)).not.toContain('Private')
  expect(projectJustGivingReport([{DonationDate:'2023-01-01T12:00:00Z'}])[0].date).toBe('2023-01-01T12:00:00Z')
})

it('surfaces duplicate references without choosing a version or merging rows',()=>{
  const rows=projectJustGivingReport([{DonationRef:'same',DonationAuthAmount:20},{DonationRef:'same',DonationAuthAmount:25},{DonationRef:null}])
  expect(rows.map(row=>row.duplicateReference)).toEqual([true,true,false])
  expect(rows.map(row=>row.amount)).toEqual([20,25,null])
})

it('fails closed for malformed, unbounded or unexpected report data',()=>{
  for(const value of [{},[null],[{DonationDate:'2026-02-30'}],[{DonationAuthCurrencyCode:'usd'}],[{DonationAuthAmount:'20'}],[{DonationRef:'bad\nvalue'}],Array(2_001).fill({})])expect(()=>projectJustGivingReport(value)).toThrow('Invalid JustGiving report')
})
