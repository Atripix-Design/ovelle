import type { SquarePayment, SquareRefund } from './square'
import { squareTimestampNanos } from './square-time'

export type SquareCandidate = {
  payment: SquarePayment
  /** Null until all relevant refund pages have been read. */
  completedRefundAmount: number | null
  netAmount: number | null
  refundConsistency: 'incomplete' | 'unavailable' | 'matched' | 'mismatch'
  /** A provider customer ID is a matching hint, never an Ovelle donor identity. */
  donorMatch: 'needs_review' | 'not_provided'
}

/** Repeated pages and webhook deliveries must not double count a provider ID.
 * Equal-version disagreements fail closed instead of selecting an arbitrary row. */
function newest<T extends { id:string; updatedAt:string }>(values:readonly T[]):T[] {
  const byId = new Map<string,T>()
  for (const value of values) {
    const previous = byId.get(value.id), timestamp=squareTimestampNanos(value.updatedAt)
    if (!previous || timestamp > squareTimestampNanos(previous.updatedAt)) byId.set(value.id,value)
    else if (timestamp === squareTimestampNanos(previous.updatedAt)) {
      const fields=(item:T)=>Object.entries(item).filter(([name])=>name !== 'updatedAt').sort(([a],[b])=>a.localeCompare(b))
      if (JSON.stringify(fields(value)) !== JSON.stringify(fields(previous))) throw new Error('Conflicting Square snapshot')
    }
  }
  return [...byId.values()]
}

/** Project imported data for review, without classifying payments as donations.
 * Callers set refundCoverageComplete only after a full successful reconciliation
 * of all relevant locations/pages. This is still a snapshot of an eventually
 * consistent provider feed, so its checked time must be shown separately. */
export function projectSquareCandidates(payments:readonly SquarePayment[], refunds:readonly SquareRefund[], refundCoverageComplete:boolean):{ candidates:SquareCandidate[]; unlinkedRefunds:SquareRefund[] } {
  const currentPayments = newest(payments), currentRefunds = newest(refunds)
  const paymentIds = new Set(currentPayments.map(value=>value.id))
  const unlinkedRefunds = currentRefunds.filter(value=>!value.paymentId || !paymentIds.has(value.paymentId))
  const candidates = currentPayments.map(payment=>{
    const related = currentRefunds.filter(value=>value.paymentId === payment.id && value.status === 'COMPLETED')
    if (related.some(value=>value.currency !== payment.currency)) throw new Error('Square refund currency mismatch')
    const completed = related.reduce((total,value)=>total+value.amount,0)
    if (!Number.isSafeInteger(completed) || completed > payment.amount) throw new Error('Square refund total invalid')
    const refundConsistency: SquareCandidate['refundConsistency'] = !refundCoverageComplete ? 'incomplete' : payment.reportedRefundedAmount === null ? 'unavailable' : payment.reportedRefundedAmount === completed ? 'matched' : 'mismatch'
    const covered = refundConsistency === 'matched' && payment.status === 'COMPLETED'
    return { payment, completedRefundAmount:covered ? completed : null, netAmount:covered ? payment.amount-completed : null, refundConsistency,
      donorMatch:payment.customerId ? 'needs_review' as const : 'not_provided' as const }
  })
  return { candidates,unlinkedRefunds }
}
