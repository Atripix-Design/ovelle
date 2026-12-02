import { expect, it } from 'vitest'
import { projectStripeCandidates } from '../../../src/cloudflare/stage0/giving/stripe-projection'
import type { StripeCharge, StripeRefund, StripeDispute } from '../../../src/cloudflare/stage0/giving/stripe'

const charge:StripeCharge={id:'ch_one',status:'succeeded',paid:true,captured:1000,refunded:200,currency:'USD',created:100,customerId:'cus_one'}
const refund:StripeRefund={id:'re_one',chargeId:'ch_one',status:'succeeded',amount:200,currency:'USD',created:110}
const dispute:StripeDispute={id:'du_one',chargeId:'ch_one',status:'needs_response',amount:800,currency:'USD',created:120}

it('deduplicates exact pages but leaves all donor matching for explicit review',()=>{
  const result=projectStripeCandidates([charge,charge],[refund,refund],[],true)
  expect(result.candidates).toHaveLength(1)
  expect(result.candidates[0]).toMatchObject({netAmount:800,refundConsistency:'matched',donorMatch:'needs_review',disputeCount:0})
  expect(()=>projectStripeCandidates([charge,{...charge,refunded:300}],[refund],[],true)).toThrow('Conflicting Stripe snapshot')
})

it('withholds a net amount for incomplete, changed, pending or disputed data',()=>{
  expect(projectStripeCandidates([charge],[refund],[],false).candidates[0].netAmount).toBeNull()
  expect(projectStripeCandidates([charge],[],[],true).candidates[0]).toMatchObject({netAmount:null,refundConsistency:'mismatch'})
  expect(projectStripeCandidates([charge],[refund,{...refund,id:'re_pending',status:'pending'}],[],true).candidates[0]).toMatchObject({netAmount:null,hasUnsettledRefund:true})
  expect(projectStripeCandidates([charge],[refund],[dispute],true).candidates[0]).toMatchObject({netAmount:null,disputeCount:1})
  expect(projectStripeCandidates([charge],[{...refund,chargeId:'ch_other'}],[{...dispute,chargeId:null}],true)).toMatchObject({unlinkedRefunds:[{id:'re_one'}],unlinkedDisputes:[{id:'du_one'}]})
})
