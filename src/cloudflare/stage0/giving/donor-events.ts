import type { D1PreparedStatement } from '@cloudflare/workers-types'
import type { RequestContext } from '../contracts'
import { Stage0Error } from '../errors'
import { stripeIdentifier, type DonorRuntime } from './donor-config'
import {
  donorStripeCall, providerMoney, providerObject, providerTime, trustedStripePage, verifyDonorStripeEvent,
  type DonorStripeEvent,
} from './donor-stripe'

function metadataReference(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null
  const value = (metadata as Record<string, unknown>).ovelle_donor_attempt
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null
}

async function checkout(ctx: RequestContext, event: DonorStripeEvent, reference: string | null) {
  if (!reference) return null
  return ctx.db.prepare('SELECT id, frequency, amount FROM donor_checkouts WHERE stripe_account=? AND id=?')
    .bind(event.account, reference).first<{ id: string; frequency: 'once' | 'monthly'; amount: number }>()
}

const checkoutStates = new Map<string, string>([
  ['checkout.session.completed', 'pending'],
  ['checkout.session.async_payment_succeeded', 'pending'],
  ['checkout.session.async_payment_failed', 'failed'],
  ['checkout.session.expired', 'expired'],
])

async function checkoutChange(ctx: RequestContext, event: DonorStripeEvent) {
  const item = event.object
  const attempt = await checkout(ctx, event, metadataReference(item.metadata))
  if (!attempt) return null
  if (item.object !== 'checkout.session' || !stripeIdentifier(item.id, 'cs_') ||
      item.client_reference_id !== attempt.id || item.currency !== 'usd' || item.amount_total !== attempt.amount) throw new Stage0Error('configuration')
  return ctx.db.prepare(`UPDATE donor_checkouts
    SET stripe_session=?, status=CASE WHEN status IN ('paid','failed') THEN status ELSE ? END
    WHERE stripe_account=? AND id=? AND (stripe_session IS NULL OR stripe_session=?)`)
    .bind(item.id, checkoutStates.get(event.type)!, event.account, attempt.id, item.id)
}

const subscriptionStates = ['incomplete','incomplete_expired','trialing','active','past_due','canceled','unpaid','paused']
const subscriptionEvents = new Set(['customer.subscription.created', 'customer.subscription.updated',
  'customer.subscription.deleted', 'customer.subscription.paused', 'customer.subscription.resumed'])

async function subscriptionChange(ctx: RequestContext, runtime: DonorRuntime, event: DonorStripeEvent) {
  const snapshot = event.object
  const attempt = await checkout(ctx, event, metadataReference(snapshot.metadata))
  if (!attempt || attempt.frequency !== 'monthly') return null
  if (snapshot.object !== 'subscription' || !stripeIdentifier(snapshot.id, 'sub_')) throw new Stage0Error('configuration')
  // Stripe does not promise event order, so reconcile against its current subscription.
  const item = await donorStripeCall(runtime, event.account, `/v1/subscriptions/${snapshot.id}`, 'GET')
  if (item.id !== snapshot.id || item.object !== 'subscription' || item.livemode !== runtime.livemode ||
      metadataReference(item.metadata) !== attempt.id || !stripeIdentifier(item.customer, 'cus_') ||
      typeof item.status !== 'string' || !subscriptionStates.includes(item.status)) throw new Stage0Error('configuration')
  const items = providerObject(item.items).data
  if (!Array.isArray(items) || items.length !== 1) throw new Stage0Error('configuration')
  const end = providerObject(items[0]).current_period_end
  const canceled = item.status === 'canceled'
  if (canceled && !providerTime(item.canceled_at)) throw new Stage0Error('configuration')
  const billable = ['active', 'trialing'].includes(item.status) && item.cancel_at_period_end === false && item.cancel_at == null
  return ctx.db.prepare(`INSERT INTO donor_subscriptions
    (stripe_account,id,checkout_id,customer_id,status,next_payment_at,canceled_at,event_at) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(stripe_account,id) DO UPDATE SET status=excluded.status, next_payment_at=excluded.next_payment_at,
      canceled_at=excluded.canceled_at,event_at=excluded.event_at
    WHERE checkout_id=excluded.checkout_id AND customer_id=excluded.customer_id AND status<>'canceled' AND event_at<=excluded.event_at`)
    .bind(event.account, item.id, attempt.id, item.customer, item.status, billable && providerTime(end) ? end : null,
      canceled ? item.canceled_at as number : null, event.created)
}

function invoiceSubscriptionReference(invoice: Record<string, unknown>): string | null {
  if (!invoice.parent) return null
  const parent = providerObject(invoice.parent)
  return parent.type === 'subscription_details' && parent.subscription_details
    ? metadataReference(providerObject(parent.subscription_details).metadata) : null
}

async function invoicePayment(ctx: RequestContext, runtime: DonorRuntime, event: DonorStripeEvent,
  item = event.object, includedInvoice?: Record<string, unknown>) {
  if (item.object !== 'invoice_payment' || item.status !== 'paid' || !stripeIdentifier(item.invoice, 'in_') ||
      !item.payment || item.livemode !== runtime.livemode) throw new Stage0Error('configuration')
  const payment = providerObject(item.payment)
  // An invoice manually marked paid or a non-Stripe ledger entry is not money received by Checkout.
  if (payment.type !== 'payment_intent' || !stripeIdentifier(payment.payment_intent, 'pi_')) return []
  const invoice = includedInvoice ?? await donorStripeCall(runtime, event.account, `/v1/invoices/${item.invoice}`, 'GET')
  if (invoice.object !== 'invoice' || invoice.id !== item.invoice || invoice.livemode !== runtime.livemode) throw new Stage0Error('configuration')
  const recurring = invoiceSubscriptionReference(invoice)
  const attempt = await checkout(ctx, event, recurring ?? metadataReference(invoice.metadata))
  if (!attempt) return []
  const paidAt = providerObject(item.status_transitions).paid_at
  if ((recurring ? 'monthly' : 'once') !== attempt.frequency || item.amount_paid !== attempt.amount ||
      !providerMoney(item.amount_paid) || item.amount_paid === 0 || item.currency !== 'usd' || invoice.currency !== 'usd' ||
      !providerTime(paidAt)) throw new Stage0Error('configuration')
  return [
    ctx.db.prepare(`INSERT INTO donor_payments(stripe_account,id,checkout_id,invoice_id,amount,currency,paid_at,confirmation_url) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(stripe_account,id) DO NOTHING`).bind(event.account, payment.payment_intent, attempt.id, item.invoice,
        item.amount_paid, item.currency, paidAt, trustedStripePage(invoice.hosted_invoice_url, 'invoice.stripe.com')),
    ctx.db.prepare(`UPDATE donor_checkouts SET status='paid' WHERE stripe_account=? AND id=? AND
      EXISTS(SELECT 1 FROM donor_payments WHERE stripe_account=? AND id=? AND checkout_id=?)`)
      .bind(event.account, attempt.id, event.account, payment.payment_intent, attempt.id),
  ]
}

async function paidInvoice(ctx: RequestContext, runtime: DonorRuntime, event: DonorStripeEvent) {
  const invoice = event.object
  if (invoice.object !== 'invoice' || invoice.livemode !== runtime.livemode || !stripeIdentifier(invoice.id, 'in_')) {
    throw new Stage0Error('configuration')
  }
  const attempt = await checkout(ctx, event, invoiceSubscriptionReference(invoice) ?? metadataReference(invoice.metadata))
  if (!attempt) return []
  // Checkout invoices have one processor payment. Listen to invoice.paid as
  // well as invoice_payment.paid but require the same underlying paid intent.
  const payments = await donorStripeCall(runtime, event.account,
    `/v1/invoice_payments?invoice=${invoice.id}&status=paid&limit=10`, 'GET')
  if (payments.object !== 'list' || payments.has_more !== false || !Array.isArray(payments.data) ||
      payments.data.length > 10) throw new Stage0Error('configuration')
  return (await Promise.all(payments.data.map(item => invoicePayment(ctx, runtime, event, providerObject(item), invoice)))).flat()
}

const refundStates = ['pending', 'requires_action', 'succeeded', 'failed', 'canceled']
const disputeStates = ['warning_needs_response','warning_under_review','warning_closed','needs_response','under_review',
  'appeal_needs_response','appeal_under_review','won','lost','prevented']

function refundChange(ctx: RequestContext, runtime: DonorRuntime, event: DonorStripeEvent) {
  const item = event.object
  if (item.object !== 'refund' || !stripeIdentifier(item.id,'re_') || !refundStates.includes(item.status as string) ||
      !providerMoney(item.amount) || item.amount === 0 || item.livemode !== runtime.livemode) throw new Stage0Error('configuration')
  if (!stripeIdentifier(item.payment_intent, 'pi_') || item.currency !== 'usd') return null
  // A refund can arrive before its invoice. Retain just the signed processor
  // references and outcome; private history joins only a known donor payment.
  return ctx.db.prepare(`INSERT INTO donor_refunds(stripe_account,id,payment_id,amount,status,event_at)
    VALUES(?,?,?,?,?,?) ON CONFLICT(stripe_account,id) DO UPDATE SET status=excluded.status,event_at=excluded.event_at
    WHERE payment_id=excluded.payment_id AND amount=excluded.amount AND event_at<=excluded.event_at
    AND status NOT IN ('succeeded','failed','canceled')`)
    .bind(event.account, item.id, item.payment_intent, item.amount, item.status as string, event.created)
}

function disputeChange(ctx: RequestContext, runtime: DonorRuntime, event: DonorStripeEvent) {
  const item = event.object
  if (item.object !== 'dispute' || !stripeIdentifier(item.id,'du_') || !disputeStates.includes(item.status as string) ||
      item.livemode !== runtime.livemode) throw new Stage0Error('configuration')
  if (!stripeIdentifier(item.payment_intent, 'pi_') || item.currency !== 'usd') return null
  return ctx.db.prepare(`INSERT INTO donor_disputes(stripe_account,id,payment_id,status,event_at)
    VALUES(?,?,?,?,?) ON CONFLICT(stripe_account,id) DO UPDATE SET status=excluded.status,event_at=excluded.event_at
    WHERE payment_id=excluded.payment_id AND event_at<=excluded.event_at
    AND (status NOT IN ('won','lost','warning_closed','prevented') OR excluded.status IN ('appeal_needs_response','appeal_under_review'))`)
    .bind(event.account, item.id, item.payment_intent, item.status as string, event.created)
}

async function eventStatements(ctx: RequestContext, runtime: DonorRuntime, event: DonorStripeEvent): Promise<D1PreparedStatement[]> {
  if (event.type === 'invoice_payment.paid') return invoicePayment(ctx, runtime, event)
  if (event.type === 'invoice.paid') return paidInvoice(ctx, runtime, event)
  let change: D1PreparedStatement | null = null
  if (checkoutStates.has(event.type)) change = await checkoutChange(ctx, event)
  else if (subscriptionEvents.has(event.type)) change = await subscriptionChange(ctx, runtime, event)
  else if (['refund.created', 'refund.updated', 'refund.failed'].includes(event.type)) change = refundChange(ctx, runtime, event)
  else if (['charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed'].includes(event.type)) change = disputeChange(ctx, runtime, event)
  return change ? [change] : []
}

export async function handleDonorStripeEvent(ctx: RequestContext, runtime: DonorRuntime, request: Request) {
  const event = await verifyDonorStripeEvent(request, runtime, ctx.clock.now())
  const dashboardApproved = runtime.funds.some(fund => fund.stripeAccount === event.account)
  if (!dashboardApproved && !await ctx.db.prepare('SELECT 1 FROM donor_checkouts WHERE stripe_account=? LIMIT 1').bind(event.account).first()) return
  if (await ctx.db.prepare('SELECT 1 FROM donor_stripe_events WHERE stripe_account=? AND id=?').bind(event.account, event.id).first()) return
  const changes = await eventStatements(ctx, runtime, event)
  if (!changes.length) return
  // Event receipt and projection share one atomic D1 batch. Unique provider
  // references and monotonic updates also tolerate concurrent delivery.
  await ctx.db.batch([...changes, ctx.db.prepare('INSERT OR IGNORE INTO donor_stripe_events VALUES(?,?,?)')
    .bind(event.account, event.id, ctx.clock.now())])
}
