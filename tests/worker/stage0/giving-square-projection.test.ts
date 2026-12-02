import { expect, it } from 'vitest'
import { projectSquareCandidates } from '../../../src/cloudflare/stage0/giving/square-projection'
import type { SquarePayment, SquareRefund } from '../../../src/cloudflare/stage0/giving/square'
const payment:SquarePayment={id:'payment',status:'COMPLETED',amount:10000,baseAmount:10000,tipAmount:0,reportedRefundedAmount:2000,currency:'USD',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-02T00:00:00Z',customerId:'customer'}
const refund:SquareRefund={id:'refund',paymentId:'payment',status:'COMPLETED',amount:2000,currency:'USD',createdAt:'2026-01-03T00:00:00Z',updatedAt:'2026-01-04T00:00:00Z'}
it('deduplicates by provider ID, applies only completed refunds, and never automatically matches a donor',()=>{
  const result=projectSquareCandidates([payment,payment],[refund,refund,{...refund,id:'pending',status:'PENDING',amount:1000}],true)
  expect(result.candidates).toEqual([{payment,completedRefundAmount:2000,netAmount:8000,refundConsistency:'matched',donorMatch:'needs_review'}])
})
it('keeps partial refund coverage and uncompleted payments out of received amounts',()=>{
  expect(projectSquareCandidates([payment],[refund],false).candidates[0]).toMatchObject({completedRefundAmount:null,netAmount:null,refundConsistency:'incomplete'})
  expect(projectSquareCandidates([{...payment,reportedRefundedAmount:3000}],[refund],true).candidates[0]).toMatchObject({netAmount:null,refundConsistency:'mismatch'})
  expect(projectSquareCandidates([{...payment,reportedRefundedAmount:null}],[],true).candidates[0]).toMatchObject({netAmount:null,refundConsistency:'unavailable'})
  const pending={...payment,status:'APPROVED' as const,customerId:null}
  expect(projectSquareCandidates([pending],[],true).candidates[0]).toMatchObject({completedRefundAmount:null,netAmount:null,donorMatch:'not_provided'})
  expect(projectSquareCandidates([], [refund], true).unlinkedRefunds).toEqual([refund])
})
it('uses the newest snapshot and rejects contradictory or invalid refunds',()=>{
  const later={...payment,status:'CANCELED' as const,updatedAt:'2026-01-05T00:00:00Z'}
  expect(projectSquareCandidates([later,payment],[],true).candidates[0].payment).toEqual(later)
  expect(()=>projectSquareCandidates([payment,{...payment,status:'FAILED'}],[],true)).toThrow('Conflicting Square snapshot')
  const fine={...payment,status:'FAILED' as const,updatedAt:'2026-01-02T00:00:00.000000001Z'}
  expect(projectSquareCandidates([fine,payment],[],true).candidates[0].payment.status).toBe('FAILED')
  expect(projectSquareCandidates([payment,{...payment,updatedAt:'2026-01-01T19:00:00-05:00'}],[],true).candidates).toHaveLength(1)
  expect(()=>projectSquareCandidates([payment],[{...refund,currency:'EUR'}],true)).toThrow('Square refund currency mismatch')
  expect(()=>projectSquareCandidates([payment],[{...refund,amount:10001}],true)).toThrow('Square refund total invalid')
})
