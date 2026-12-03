import { liveSessionCondition, loadLiveSession } from '../auth/sessions'
import type { Principal, RequestContext } from '../contracts'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { donorFundSlug, stripeIdentifier, type DonorRuntime } from './donor-config'
import { donorPaymentRows } from './donor-ledger'
import { donorStripeCall, trustedStripePage } from './donor-stripe'

type DonorContext = RequestContext & { principal: Principal }
type Checkout = {
  id: string; stripe_account: string; organization_id: string; fund_slug: string; fund_name: string
  amount: number; currency: 'usd'; frequency: 'once' | 'monthly'; status: string
  expires_at: number; stripe_session: string | null
}

export async function getDonationFund(ctx: RequestContext, runtime: DonorRuntime | undefined, slug: string) {
  const fund = runtime?.collecting && runtime.funds.find(candidate => candidate.slug === slug && donorFundSlug.test(slug))
  if (!fund) throw new Stage0Error('not_found')
  const organization = await ctx.db.prepare(`SELECT name, contact_email AS contactEmail FROM organizations o WHERE id=?
    AND (? IS NULL OR EXISTS(SELECT 1 FROM programs p WHERE p.id=? AND p.organization_id=o.id AND p.archived_at IS NULL))`)
    .bind(fund.organizationId, fund.programId, fund.programId).first<{ name: string; contactEmail: string | null }>()
  if (!organization) throw new Stage0Error('not_found')
  return { fund, organization }
}

export async function donorSession(ctx: DonorContext) {
  const session = await loadLiveSession(ctx, ctx.principal)
  if (session.assurance === 'enrollment') throw new Stage0Error('forbidden')
  return liveSessionCondition(ctx.principal, ctx.clock.now())
}

export async function beginDonorCheckout(ctx: DonorContext, runtime: DonorRuntime, slug: string, key: string, body: unknown) {
  const { amount, frequency } = exactObject(body, ['amount', 'frequency'])
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 100 || amount > 500000 ||
      (frequency !== 'once' && frequency !== 'monthly') || !/^[A-Za-z0-9_-]{16,128}$/.test(key)) {
    throw new Stage0Error('invalid_input')
  }
  const live = await donorSession(ctx)
  const { fund, organization } = await getDonationFund(ctx, runtime, slug)
  const now = Math.floor(ctx.clock.now() / 1000)
  const donor = ctx.principal.accountId
  const id = ctx.ids.next()
  // Releasing an expired reservation is safe: Stripe expires the session at the same deadline.
  await ctx.db.batch([
    ctx.db.prepare(`UPDATE donor_checkouts SET status='expired' WHERE donor_id=? AND organization_id=? AND fund_slug=?
      AND status='open' AND expires_at<=? AND ${live.sql}`).bind(donor, fund.organizationId, slug, now, ...live.values),
    ctx.db.prepare(`INSERT OR IGNORE INTO donor_checkouts
      (id,donor_id,organization_id,fund_slug,fund_name,program_id,stripe_account,request_key,amount,frequency,currency,created_at,expires_at)
      SELECT ?,?,?,?,?,?,?,?,?,?, 'usd', ?,? WHERE ${live.sql}
      AND (SELECT count(*) FROM donor_checkouts WHERE donor_id=? AND created_at>?) < 12
      AND (?='once' OR NOT EXISTS(SELECT 1 FROM donor_checkouts prior
        LEFT JOIN donor_subscriptions subscription ON subscription.checkout_id=prior.id
        WHERE prior.donor_id=? AND prior.organization_id=? AND prior.fund_slug=? AND prior.frequency='monthly'
        AND (prior.status IN ('open','pending') OR subscription.status NOT IN ('canceled','incomplete_expired'))))`)
      .bind(id, donor, fund.organizationId, slug, fund.name, fund.programId, fund.stripeAccount, key, amount,
        frequency, now, now + 3600, ...live.values, donor, now - 86400, frequency, donor, fund.organizationId, slug),
  ])
  const checkout = await ctx.db.prepare(`SELECT * FROM donor_checkouts WHERE donor_id=? AND request_key=? AND ${live.sql}`)
    .bind(donor, key, ...live.values).first<Checkout>()
  if (!checkout) throw new Stage0Error('conflict')
  if (checkout.organization_id !== fund.organizationId || checkout.fund_slug !== slug ||
      checkout.amount !== amount || checkout.frequency !== frequency || checkout.stripe_account !== fund.stripeAccount ||
      checkout.status !== 'open' || checkout.expires_at <= now) throw new Stage0Error('conflict')
  const checkoutId = checkout.id
  let session: Record<string, unknown>
  if (checkout.stripe_session) {
    session = await donorStripeCall(runtime, fund.stripeAccount, `/v1/checkout/sessions/${checkout.stripe_session}`, 'GET')
  } else {
    // Stripe accepts explicit expiry no less than thirty minutes in the future.
    // Never rebuild ambiguous attempts with a new expiry or provider key.
    if (checkout.expires_at - now < 1860) throw new Stage0Error('conflict')
    const destination = `${ctx.config.origin}/give/${slug}`
    const fields = new URLSearchParams({
      mode: frequency === 'monthly' ? 'subscription' : 'payment',
      client_reference_id: checkoutId, expires_at: String(checkout.expires_at),
      success_url: `${destination}?payment=returned`, cancel_url: destination,
      'metadata[ovelle_donor_attempt]': checkoutId,
      'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': String(amount),
      'line_items[0][price_data][product_data][name]': checkout.fund_name,
      integration_identifier: 'ovelle_giving_xoqpyvmu', 'adaptive_pricing[enabled]': 'false',
    })
    if (frequency === 'monthly') {
      fields.set('line_items[0][price_data][recurring][interval]', 'month')
      fields.set('subscription_data[metadata][ovelle_donor_attempt]', checkoutId)
    } else {
      fields.set('invoice_creation[enabled]', 'true')
      fields.set('invoice_creation[invoice_data][metadata][ovelle_donor_attempt]', checkoutId)
    }
    session = await donorStripeCall(runtime, fund.stripeAccount, '/v1/checkout/sessions', 'POST', fields, `donor-checkout-${checkoutId}`)
  }
  const url = trustedStripePage(session.url, 'checkout.stripe.com')
  if (session.object !== 'checkout.session' || session.client_reference_id !== checkoutId ||
      !stripeIdentifier(session.id, 'cs_') || session.livemode !== runtime.livemode || session.status !== 'open' ||
      session.amount_total !== amount || session.currency !== checkout.currency || !url) throw new Stage0Error('configuration')
  const current = await donorSession(ctx)
  const stored = await ctx.db.prepare(`UPDATE donor_checkouts SET stripe_session=?
    WHERE id=? AND donor_id=? AND status='open' AND ${current.sql} AND (stripe_session IS NULL OR stripe_session=?)`)
    .bind(session.id, checkoutId, donor, ...current.values, session.id).run()
  if (stored.meta.changes !== 1) throw new Stage0Error('conflict')
  return { url, organization: organization.name }
}

export async function donorHistory(ctx: DonorContext) {
  const live = await donorSession(ctx)
  const donor = ctx.principal.accountId
  const [payments, commitments, checkout] = await ctx.db.batch([
    donorPaymentRows(ctx, { sql: `c.donor_id=? AND ${live.sql}`, values: [donor, ...live.values] }),
    ctx.db.prepare(`SELECT c.id, o.name AS organization, c.fund_name AS fund, c.amount, c.currency, s.status,
      s.next_payment_at AS nextPaymentAt, s.canceled_at AS canceledAt
      FROM donor_subscriptions s JOIN donor_checkouts c ON c.id=s.checkout_id JOIN organizations o ON o.id=c.organization_id
      WHERE c.donor_id=? AND ${live.sql} ORDER BY c.created_at DESC,c.id DESC LIMIT 100`).bind(donor, ...live.values),
    ctx.db.prepare(`SELECT c.id, c.fund_slug AS fundSlug, c.fund_name AS fund, o.name AS organization, c.amount,
      c.currency, c.frequency, CASE WHEN c.status='open' AND c.expires_at<=? THEN 'expired' ELSE c.status END AS status
      FROM donor_checkouts c JOIN organizations o ON o.id=c.organization_id WHERE c.donor_id=? AND c.status<>'paid' AND ${live.sql}
      ORDER BY c.created_at DESC,c.id DESC LIMIT 25`).bind(Math.floor(ctx.clock.now() / 1000), donor, ...live.values),
  ])
  return { payments: payments.results, commitments: commitments.results, checkout: checkout.results }
}

export async function donorSubscriptionAction(ctx: DonorContext, runtime: DonorRuntime, checkoutId: string, action: 'cancel' | 'manage') {
  const live = await donorSession(ctx)
  const row = await ctx.db.prepare(`SELECT s.id, s.stripe_account, s.customer_id, s.status, s.canceled_at
    FROM donor_subscriptions s JOIN donor_checkouts c ON c.id=s.checkout_id
    WHERE c.donor_id=? AND c.id=? AND ${live.sql}`).bind(ctx.principal.accountId, checkoutId, ...live.values)
    .first<{ id: string; stripe_account: string; customer_id: string; status: string; canceled_at: number | null }>()
  if (!row) throw new Stage0Error('not_found')
  if (!stripeIdentifier(row.id, 'sub_') || !stripeIdentifier(row.customer_id, 'cus_')) throw new Stage0Error('configuration')
  if (action === 'manage') {
    const portal = await donorStripeCall(runtime, row.stripe_account, '/v1/billing_portal/sessions', 'POST',
      new URLSearchParams({ customer: row.customer_id, return_url: `${ctx.config.origin}/giving` }))
    const url = trustedStripePage(portal.url, 'billing.stripe.com')
    if (!url || portal.object !== 'billing_portal.session' || portal.customer !== row.customer_id || portal.livemode !== runtime.livemode) {
      throw new Stage0Error('configuration')
    }
    await donorSession(ctx)
    return { url }
  }
  if (row.status === 'canceled') return { canceledAt: row.canceled_at }
  const subscriptionPath = `/v1/subscriptions/${row.id}`
  const current = () => donorStripeCall(runtime, row.stripe_account, subscriptionPath, 'GET')
  let canceled = await current()
  if (canceled.object !== 'subscription' || canceled.livemode !== runtime.livemode ||
      canceled.id !== row.id || canceled.customer !== row.customer_id) throw new Stage0Error('configuration')
  if (canceled.status !== 'canceled') {
    await donorSession(ctx)
    try {
      canceled = await donorStripeCall(runtime, row.stripe_account,
        subscriptionPath + '?invoice_now=false&prorate=false', 'DELETE')
    } catch {
      // A lost response or concurrent cancellation can still have succeeded.
      // Re-read Stripe before confirming any outcome.
      canceled = await current()
    }
  }
  if (canceled.object !== 'subscription' || canceled.livemode !== runtime.livemode || canceled.id !== row.id ||
      canceled.customer !== row.customer_id || canceled.status !== 'canceled' || !Number.isSafeInteger(canceled.canceled_at) ||
      (canceled.canceled_at as number) <= 0) throw new Stage0Error('configuration')
  const canceledAt = canceled.canceled_at as number
  await ctx.db.prepare(`UPDATE donor_subscriptions SET status='canceled', canceled_at=?, next_payment_at=NULL, event_at=max(event_at,?)
    WHERE stripe_account=? AND id=? AND checkout_id=?`).bind(canceledAt, canceledAt, row.stripe_account, row.id, checkoutId).run()
  return { canceledAt }
}
