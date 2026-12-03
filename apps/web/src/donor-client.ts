import { browserRequestOptions } from './browser-account-client'

export type Frequency = 'once' | 'monthly'
type Gift = { id: string; organization: string; fund: string; amount: number; currency: string }
export type Payment = Gift & { paidAt: number; refunded: number; disputed: 0 | 1; confirmationUrl: string | null }
export type Commitment = Gift & { status: string; nextPaymentAt: number | null; canceledAt: number | null }
export type Attempt = Gift & { fundSlug: string; frequency: Frequency; status: string }
export type DonationHistory = { payments: Payment[]; commitments: Commitment[]; checkout: Attempt[] }

export class DonorRequestError extends Error {
  readonly status: number
  constructor(status: number) {
    super('Giving request unavailable')
    this.status = status
  }
}

async function donorRequest<Result>(path: string, csrf?: string, data?: object, key?: string): Promise<Result> {
  const response = await fetch(`/api/v1/giving${path}`, csrf ? {
    ...browserRequestOptions, method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, ...(key ? { 'Idempotency-Key': key } : {}) },
    body: JSON.stringify(data ?? {}),
  } : browserRequestOptions)
  if (!response.ok) throw new DonorRequestError(response.status)
  return await response.json() as Result
}

export function getFund(slug: string) {
  return donorRequest<{ fund: string; organization: string; contactEmail: string | null }>(`/funds/${encodeURIComponent(slug)}`)
}
export function createCheckout(slug: string, csrf: string, amount: number, frequency: Frequency, key: string) {
  return donorRequest<{ url: string }>(`/funds/${encodeURIComponent(slug)}/checkout`, csrf, { amount, frequency }, key)
}
export function getDonorHistory() { return donorRequest<DonationHistory>('/history') }
export function cancelRecurring(id: string, csrf: string) {
  return donorRequest<{ canceledAt: number }>(`/subscriptions/${encodeURIComponent(id)}/cancel`, csrf)
}
export function manageRecurring(id: string, csrf: string) {
  return donorRequest<{ url: string }>(`/subscriptions/${encodeURIComponent(id)}/manage`, csrf)
}
