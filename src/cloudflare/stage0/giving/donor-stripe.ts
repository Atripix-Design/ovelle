import { Stage0Error } from '../errors'
import { stripeRequest } from './stripe'
import { stripeIdentifier, type DonorRuntime } from './donor-config'

export function providerObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Stage0Error('configuration')
  return value as Record<string, unknown>
}

export const providerMoney = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
export const providerTime = (value: unknown): value is number =>
  providerMoney(value) && value > 0 && value < 100000000000

export function trustedStripePage(value: unknown, hostname: string): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    const url = new URL(value)
    return url.origin === `https://${hostname}` && !url.username && !url.password ? url.href : null
  } catch { return null }
}

export async function donorStripeCall(runtime: DonorRuntime, stripeAccount: string, path: string,
  method: 'GET' | 'POST' | 'DELETE', fields?: URLSearchParams, idempotencyKey?: string) {
  const url = new URL(path, 'https://api.stripe.com')
  if (url.origin !== 'https://api.stripe.com' || !stripeIdentifier(stripeAccount, 'acct_')) throw new Stage0Error('configuration')
  const headers = new Headers({
    Authorization: `Bearer ${runtime.key}`, 'Stripe-Account': stripeAccount,
    'Stripe-Version': '2026-11-18.endive', Accept: 'application/json',
  })
  if (fields) headers.set('Content-Type', 'application/x-www-form-urlencoded')
  if (idempotencyKey) headers.set('Idempotency-Key', idempotencyKey)
  return stripeRequest(runtime.fetcher ?? fetch, url.href, { method, headers, body: fields?.toString() })
}

const prefix = new TextEncoder()
async function rawWebhook(request: Request): Promise<Uint8Array<ArrayBuffer>> {
  if (request.headers.get('Content-Type')?.toLowerCase().split(';')[0].trim() !== 'application/json' || !request.body) {
    throw new Stage0Error('invalid_input')
  }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 256_000) throw new Stage0Error('invalid_input')
      chunks.push(value)
    }
    const body = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength }
    return body
  } finally { await reader.cancel() }
}

export async function verifyDonorStripeEvent(request: Request, runtime: DonorRuntime, now: number) {
  const signature = request.headers.get('Stripe-Signature') ?? ''
  if (!signature || signature.length > 1024) throw new Stage0Error('forbidden')
  const fields = signature.split(',').map(field => field.trim())
  const timestamps = fields.filter(field => /^t=\d{1,12}$/.test(field))
  const versions = fields.filter(field => /^v1=[a-f0-9]{64}$/.test(field))
  if (timestamps.length !== 1 || !versions.length || versions.length > 4) throw new Stage0Error('forbidden')
  const timestamp = timestamps[0].slice(2)
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300) throw new Stage0Error('forbidden')
  const body = await rawWebhook(request)
  const envelope = prefix.encode(`${timestamp}.`)
  const signed = new Uint8Array(envelope.length + body.length)
  signed.set(envelope)
  signed.set(body, envelope.length)
  const key = await crypto.subtle.importKey('raw', prefix.encode(runtime.signingSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  const verified = await Promise.all(versions.map(version => {
    const hex = version.slice(3)
    const bytes = Uint8Array.from({ length: 32 }, (_, index) => parseInt(hex.slice(index * 2, index * 2 + 2), 16))
    return crypto.subtle.verify('HMAC', key, bytes, signed)
  }))
  if (!verified.some(Boolean)) throw new Stage0Error('forbidden')
  let value: unknown
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(body)) }
  catch { throw new Stage0Error('invalid_input') }
  const event = providerObject(value)
  if (event.object !== 'event' || !stripeIdentifier(event.id, 'evt_') || !stripeIdentifier(event.account, 'acct_') ||
      event.livemode !== runtime.livemode || event.api_version !== '2026-11-18.endive' ||
      typeof event.type !== 'string' || !providerTime(event.created)) throw new Stage0Error('invalid_input')
  return {
    id: event.id, account: event.account, type: event.type, created: event.created,
    object: providerObject(providerObject(event.data).object),
  }
}

export type DonorStripeEvent = Awaited<ReturnType<typeof verifyDonorStripeEvent>>
