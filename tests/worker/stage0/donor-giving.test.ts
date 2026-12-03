import { expect, it } from 'vitest'
import type { SendEmail } from '@cloudflare/workers-types'
import productionWorker from '../../../src/cloudflare/worker-production'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { createStage0Backend } from '../../../src/cloudflare/stage0/backend'
import { listGivingRecords } from '../../../src/cloudflare/stage0/giving/records'
import { donorRuntime, type DonorRuntime } from '../../../src/cloudflare/stage0/giving/donor-config'

const origin = 'https://dev.ovelle.org'
const stripeAccount = 'acct_fixture'
const key = 'rk_test_syntheticOnlyKey123456789'
const secret = 'whsec_syntheticOnlySigningKey123456'
const version = '2026-11-18.endive'
const once = { amount: 3000, frequency: 'once' }
const monthly = { amount: 1250, frequency: 'monthly' }

const flags = {
  APP_ENV: 'development', DONOR_STRIPE_ENABLED: 'true', DONOR_STRIPE_KEY: key, DONOR_STRIPE_SIGNING_SECRET: secret,
  DONOR_STRIPE_FUNDS: '[{"slug":"test-fund","organizationId":"org-a","stripeAccount":"acct_fixture","name":"Youth program","programId":"a1"}]',
}

it('fails closed when a credential has the wrong mode or an account maps to two nonprofits', () => {
  expect(donorRuntime({ ...flags, DONOR_STRIPE_ENABLED: 'false' }, 'development')).toBeUndefined()
  expect(() => donorRuntime({ ...flags, APP_ENV: 'production' }, 'production')).toThrow('configuration')
  expect(() => donorRuntime({
    ...flags, DONOR_STRIPE_FUNDS: flags.DONOR_STRIPE_FUNDS.replace(/]$/, ',{"slug":"wrong","organizationId":"org-b","stripeAccount":"acct_fixture","name":"Wrong","programId":null}]'),
  }, 'development')).toThrow('configuration')
})

it('reconciles two paid gifts, an out-of-order refund and account-owned cancellation through signed D1 routes', async () => {
  const { ctx, db, execute } = await databaseFixture()
  await execute("INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES('donor','donor@example.test','Donor',1,1)").run()
  const donor = await issueSession(ctx, { accountId: 'donor', method: 'passkey' }, 'browser')
  const owner = await issueSession(ctx, { accountId: 'a', method: 'passkey' }, 'browser')
  const now = Math.floor(ctx.clock.now() / 1000)
  const invoices = new Map<string, object>()
  const sessions = new Map<string, Record<string, unknown>>()
  const requestKeys: string[] = []
  let subscription: Record<string, unknown> = {}
  let loseResponse = true
  let cancellations = 0

  const provider: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : (input as URL).href)
    const headers = new Headers(init?.headers)
    expect(url.origin).toBe('https://api.stripe.com')
    expect(headers.get('Stripe-Account')).toBe(stripeAccount)
    expect(headers.get('Stripe-Version')).toBe(version)
    expect(headers.get('Authorization')).toBe(`Bearer ${key}`)
    if (url.pathname === '/v1/checkout/sessions') {
      const requestKey = headers.get('Idempotency-Key')!
      const fields = new URLSearchParams(String(init?.body))
      const attemptId = fields.get('client_reference_id')!
      requestKeys.push(requestKey)
      expect(requestKey).toBe('donor-checkout-' + attemptId)
      expect(fields.get('line_items[0][price_data][product_data][name]')).toBe('Youth program')
      expect(fields.get('success_url')).toBe(origin + '/give/test-fund?payment=returned')
      expect(fields.has('payment_method_types[0]')).toBe(false)
      const recurring = fields.get('mode') === 'subscription'
      const metadataField = recurring ? 'subscription_data[metadata][ovelle_donor_attempt]' : 'invoice_creation[invoice_data][metadata][ovelle_donor_attempt]'
      expect(fields.get(metadataField)).toBe(attemptId)
      const session = sessions.get(attemptId) ?? {
        id: recurring ? 'cs_test_monthly' : 'cs_test_once', object: 'checkout.session', status: 'open', livemode: false,
        client_reference_id: attemptId, currency: 'usd', amount_total: Number(fields.get('line_items[0][price_data][unit_amount]')),
        url: `https://checkout.stripe.com/c/pay/${attemptId}`, metadata: { ovelle_donor_attempt: attemptId },
      }
      sessions.set(attemptId, session)
      if (loseResponse) { loseResponse = false; throw new Error('Fixture transport lost the accepted response') }
      return Response.json(session)
    }
    if (url.pathname.startsWith('/v1/checkout/sessions/')) {
      const session = [...sessions.values()].find(entry => entry.id === url.pathname.split('/').at(-1))
      return session ? Response.json(session) : Response.json({}, { status: 404 })
    }
    if (url.pathname === '/v1/invoice_payments') {
      expect(url.searchParams.get('invoice')).toBe('in_once')
      expect(url.searchParams.get('status')).toBe('paid')
      return Response.json({ object: 'list', url: '/v1/invoice_payments', has_more: false, data: [paid('in_once', 'pi_once', once.amount)] })
    }
    if (url.pathname.startsWith('/v1/invoices/')) {
      const invoice = invoices.get(url.pathname.split('/').at(-1)!)
      return invoice ? Response.json(invoice) : Response.json({}, { status: 404 })
    }
    if (url.pathname === '/v1/subscriptions/sub_monthly') {
      if (init?.method === 'DELETE') {
        cancellations++
        expect(url.searchParams.get('invoice_now')).toBe('false')
        expect(url.searchParams.get('prorate')).toBe('false')
        subscription = { ...subscription, status: 'canceled', canceled_at: now + 22 }
        throw new Error('Fixture transport lost the confirmed cancellation response')
      }
      return Response.json(subscription)
    }
    if (url.pathname === '/v1/billing_portal/sessions') {
      expect(new URLSearchParams(String(init?.body)).get('customer')).toBe('cus_monthly')
      return Response.json({ object: 'billing_portal.session', customer: 'cus_monthly', livemode: false, url: 'https://billing.stripe.com/p/session/fixture' })
    }
    throw new Error('Unexpected fixture provider request: ' + url.pathname)
  }
  const config: DonorRuntime = { ...donorRuntime(flags, 'development')!, fetcher: provider }
  const backend = createStage0Backend({
    APP_ENV: 'development', AUTH_ORIGIN: origin, AUTH_RP_ID: 'dev.ovelle.org', AUTH_EMAIL_FROM: 'accounts@mail.ovelle.org',
    TURNSTILE_SITE_KEY: 'fixture-public', TURNSTILE_SECRET_KEY: 'fixture-secret',
    AUTH_ADMISSION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(29))).replaceAll('=', ''),
  }, { db, clock: ctx.clock, ids: ctx.ids, donor: config, email: { send: async () => ({ messageId: 'fixture' }) } })

  function request(path: string, actor = donor, body?: object, retryKey?: string) {
    return backend.browser(new Request(origin + '/api/v1/giving' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Cookie: `__Host-ovelle_session=${actor.token}`,
        ...(body ? { Origin: origin, 'X-CSRF-Token': actor.csrfToken!, 'Content-Type': 'application/json' } : {}),
        ...(retryKey ? { 'Idempotency-Key': retryKey } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), '192.0.2.42')
  }

  async function signed(id: string, type: string, object: object, options: { timestamp?: number; signature?: string; account?: string } = {}) {
    const t = options.timestamp ?? now
    const raw = JSON.stringify({
      object: 'event', id: 'evt_' + id, type, account: options.account ?? stripeAccount, api_version: version,
      livemode: false, created: now, data: { object },
    })
    const encoder = new TextEncoder()
    const hmac = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const mac = await crypto.subtle.sign('HMAC', hmac, encoder.encode(`${t}.${raw}`))
    const signature = options.signature ?? [...new Uint8Array(mac)].map(byte => byte.toString(16).padStart(2, '0')).join('')
    return backend.browser(new Request(origin + '/api/v1/giving/stripe/events', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${t},v1=${signature}` }, body: raw,
    }), '192.0.2.42')
  }

  expect(await (await request('/funds/test-fund')).json()).toEqual({ fund: 'Youth program', organization: 'A', contactEmail: null })
  expect((await request('/funds/test-fund/checkout', donor, { ...once, amount: 99 }, 'fixture-checkout-a')).status).toBe(400)
  expect((await request('/funds/test-fund/checkout', donor, once, 'fixture-checkout-a')).status).toBe(503)
  const resumed = await request('/funds/test-fund/checkout', donor, once, 'fixture-checkout-a')
  expect(resumed.status).toBe(201)
  expect(new Set(requestKeys).size).toBe(1)
  expect(sessions.size).toBe(1)
  expect((await request('/funds/test-fund/checkout', donor, once, 'fixture-checkout-a')).status).toBe(201)
  expect(requestKeys.length).toBe(2)
  const [one] = sessions.values()
  const oneId = one.client_reference_id
  expect((await request('/funds/test-fund/checkout', donor, monthly, 'fixture-checkout-a')).status).toBe(409)
  expect((await signed('bad', 'checkout.session.completed', one, { signature: '0'.repeat(64) })).status).toBe(403)
  expect((await signed('stale', 'checkout.session.completed', one, { timestamp: now - 301 })).status).toBe(403)
  expect((await signed('checkout_one', 'checkout.session.completed', one)).status).toBe(200)
  expect((await (await request('/history')).json() as { payments: unknown[] }).payments).toEqual([])

  const paid = (invoice: string, intent: string, amount: number) => ({
    object: 'invoice_payment', status: 'paid', livemode: false, currency: 'usd', invoice, amount_paid: amount,
    payment: { type: 'payment_intent', payment_intent: intent }, status_transitions: { paid_at: now + 8 },
  })
  const refund = { object: 'refund', id: 're_one', livemode: false, amount: 700, currency: 'usd', status: 'succeeded', payment_intent: 'pi_once' }
  expect((await signed('refund_one', 'refund.created', refund)).status).toBe(200)
  invoices.set('in_once', { object: 'invoice', livemode: false, currency: 'usd', id: 'in_once', parent: null,
    metadata: { ovelle_donor_attempt: oneId }, hosted_invoice_url: 'https://invoice.stripe.com/i/once' })
  const replayed = await Promise.all([0, 1].map(() => signed('first_paid', 'invoice_payment.paid', paid('in_once', 'pi_once', once.amount))))
  expect(replayed.map(reply => reply.status)).toEqual([200, 200])
  expect((await signed('first_paid_alias', 'invoice.paid', invoices.get('in_once')!)).status).toBe(200)
  expect((await signed('refund_older', 'refund.updated', { ...refund, status: 'pending' })).status).toBe(200)
  expect((await request('/funds/test-fund/checkout', donor, monthly, 'fixture-checkout-b')).status).toBe(201)
  const recurring = [...sessions.values()].find(session => session.id === 'cs_test_monthly')!
  const recurringId = String(recurring.client_reference_id)
  subscription = { object: 'subscription', livemode: false, id: 'sub_monthly', customer: 'cus_monthly', status: 'active',
    metadata: { ovelle_donor_attempt: recurringId }, cancel_at: null, cancel_at_period_end: false,
    items: { data: [{ current_period_end: now + 2_500_000 }] } }
  invoices.set('in_monthly', { object: 'invoice', livemode: false, currency: 'usd', id: 'in_monthly',
    parent: { type: 'subscription_details', subscription_details: { metadata: subscription.metadata } } })
  expect((await signed('sub_open', 'customer.subscription.created', subscription)).status).toBe(200)
  expect((await signed('monthly_paid', 'invoice_payment.paid', paid('in_monthly', 'pi_monthly', monthly.amount))).status).toBe(200)
  expect(await execute('SELECT count(*) AS n FROM donor_payments').first('n')).toBe(2)
  expect(await (await request('/history', owner)).json()).toEqual({ payments: [], commitments: [], checkout: [] })
  expect((await request(`/subscriptions/${recurringId}/cancel`, owner, {})).status).toBe(404)
  expect(await (await request(`/subscriptions/${recurringId}/manage`, donor, {})).json()).toEqual({
    url: 'https://billing.stripe.com/p/session/fixture',
  })
  expect(await (await request(`/subscriptions/${recurringId}/cancel`, donor, {})).json()).toEqual({ canceledAt: now + 22 })
  expect(await (await request(`/subscriptions/${recurringId}/cancel`, donor, {})).json()).toEqual({ canceledAt: now + 22 })
  expect(cancellations).toBe(1)
  expect((await signed('late_sub', 'customer.subscription.updated', { ...subscription, status: 'active' })).status).toBe(200)
  expect(await (await request('/history')).json()).toEqual({
    commitments: [expect.objectContaining({ id: recurringId, status: 'canceled', canceledAt: now + 22, nextPaymentAt: null })],
    payments: [
      expect.objectContaining({ id: 'pi_once', amount: once.amount, refunded: 700, confirmationUrl: 'https://invoice.stripe.com/i/once' }),
      expect.objectContaining({ id: 'pi_monthly', amount: monthly.amount, refunded: 0 }),
    ],
    checkout: [],
  })
  // Stripe can settle an already-started payment after cancellation. Keep that
  // financial fact while the recurring commitment stays ended.
  invoices.set('in_flight', { object: 'invoice', livemode: false, currency: 'usd', id: 'in_flight',
    parent: { type: 'subscription_details', subscription_details: { metadata: subscription.metadata } } })
  expect((await signed('late_paid', 'invoice_payment.paid', paid('in_flight', 'pi_inflight', monthly.amount))).status).toBe(200)
  const afterLatePayment = await (await request('/history')).json() as { payments: Array<{ id: string }>; commitments: unknown }
  expect(afterLatePayment.payments.map(payment => payment.id)).toContain('pi_inflight')
  expect(afterLatePayment.commitments).toEqual([
    expect.objectContaining({ id: recurringId, status: 'canceled', nextPaymentAt: null }),
  ])
  expect(await execute("SELECT count(*) AS n FROM organization_memberships WHERE account_id='donor'").first('n')).toBe(0)
  expect((await listGivingRecords(ctx, owner.principal, 'org-a')).donorPayments).toEqual([
    expect.objectContaining({ id: 'pi_once', supporter: 'Donor', refunded: 700 }),
    expect.objectContaining({ id: 'pi_monthly', supporter: 'Donor', refunded: 0 }),
    expect.objectContaining({ id: 'pi_inflight', supporter: 'Donor', refunded: 0 }),
  ])
  expect(JSON.stringify(await listGivingRecords(ctx, owner.principal, 'org-a'))).not.toContain('invoice.stripe.com')
  await expect(listGivingRecords(ctx, donor.principal, 'org-a')).rejects.toThrow('not_found')
})

it('admits the protected donation routes from the fixed production Worker', async () => {
  const { ctx, db } = await databaseFixture()
  ctx.clock.now = Date.now
  const donor = await issueSession(ctx, { accountId: 'b', method: 'passkey' }, 'browser')
  const productionOrigin = 'https://ovelle.org'
  const settings = {
    ...flags, APP_ENV: 'production', DONOR_STRIPE_KEY: key.replace('rk_test_', 'rk_live_'),
    DB: db, AUTH_EMAIL: { send: async () => ({ messageId: 'fixture' }) } as unknown as SendEmail,
    AUTH_ORIGIN: productionOrigin, AUTH_RP_ID: 'ovelle.org', AUTH_EMAIL_FROM: 'accounts@mail.ovelle.org',
    AUTH_ADMISSION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(29))).replaceAll('=', ''),
    TURNSTILE_SITE_KEY: 'fixture-public', TURNSTILE_SECRET_KEY: 'fixture-secret',
    ASSETS: { fetch: async () => new Response('asset') }, STORAGE: {}, R2_ACCOUNT_ID: 'fixture', R2_BUCKET_NAME: 'fixture',
  }
  function get(path: string, token: string | null, collect = true) {
    const request = new Request(productionOrigin + '/api/v1/giving' + path, {
      headers: { 'CF-Connecting-IP': '192.0.2.9', ...(token ? { Cookie: `__Host-ovelle_session=${token}` } : {}) },
    })
    Object.defineProperty(request, 'cf', { value: { colo: 'TST' } })
    return productionWorker.fetch(request as Parameters<typeof productionWorker.fetch>[0],
      { ...settings, DONOR_STRIPE_COLLECTION_ENABLED: String(collect) })
  }
  expect((await get('/funds/test-fund', null)).status).toBe(200)
  expect((await get('/funds/test-fund', null, false)).status).toBe(404)
  expect((await get('/history', null)).status).toBe(401)
  expect(await (await get('/history', donor.token, false)).json()).toEqual({ payments: [], commitments: [], checkout: [] })
})
