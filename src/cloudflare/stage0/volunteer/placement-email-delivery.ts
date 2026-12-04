import type { D1Database, SendEmail } from '@cloudflare/workers-types'
import { acceptedEmailMessageId, deliveryMailbox } from '../auth/mail'
import { hostedAuthOrigins } from '../config'

const minute = 60_000
export const volunteerEmailBatchSize = 12
const maxAttempts = 3
export const volunteerEmailClaimTimeout = 15 * minute
const sendTimeout = 10_000

const subjects = {
  shift_confirmed: 'Volunteer shift confirmed',
  shift_changed: 'Volunteer shift updated',
  shift_canceled: 'Volunteer shift canceled',
  hours_approved: 'Volunteer hours approved',
  hours_adjusted: 'Volunteer hours adjusted',
  hours_clarification: 'Volunteer hours need clarification',
  hours_declined: 'Volunteer hours declined',
} as const

type ClaimedEmail = {
  id: number
  recipientAccountId: string
  preferenceId: string
  kind: keyof typeof subjects
  title: string
  startsAt: number
  occurredAt: number
  approvedMinutes: number | null
  attempts: number
}

export type DeliveryOutcome =
  | { state: 'accepted'; providerId: string }
  | { state: 'retry'; delay: number }
  | { state: 'failed' | 'unknown' }

type VolunteerEmailSender = (recipient: string, row: ClaimedEmail) => Promise<DeliveryOutcome>
const definiteRejections = new Set([
  'E_VALIDATION_ERROR', 'E_FIELD_MISSING', 'E_SENDER_NOT_VERIFIED', 'E_SENDER_DOMAIN_NOT_AVAILABLE',
  'E_SENDER_DOMAIN_NOT_CONFIGURED', 'E_RECIPIENT_NOT_ALLOWED', 'E_RECIPIENT_PLAN_RESTRICTED',
  'E_RECIPIENT_SUPPRESSED', 'E_ACCOUNT_SUSPENDED', 'E_CONTENT_TOO_LARGE', 'E_DELIVERY_FAILED',
  'E_TOO_MANY_RECIPIENTS', 'E_TOO_MANY_ATTACHMENTS', 'E_HEADER_NOT_ALLOWED', 'E_HEADER_USE_API_FIELD',
  'E_HEADER_VALUE_INVALID', 'E_HEADER_VALUE_TOO_LONG', 'E_HEADER_NAME_INVALID', 'E_HEADERS_TOO_LARGE',
  'E_HEADERS_TOO_MANY',
])

function rejected(error: unknown): DeliveryOutcome {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  // Only documented refusals can be queued again. A transport failure may follow acceptance.
  if (code === 'E_RATE_LIMIT_EXCEEDED') return { state: 'retry', delay: minute }
  if (code === 'E_EMAIL_SENDING_NOT_READY') return { state: 'retry', delay: 5 * minute }
  if (code === 'E_DAILY_LIMIT_EXCEEDED') return { state: 'retry', delay: 24 * 60 * minute }
  return typeof code === 'string' && definiteRejections.has(code) ? { state: 'failed' } : { state: 'unknown' }
}

export function emailOutcomeState(outcome: DeliveryOutcome | { state: 'skipped' }, attempts: number, now: number) {
  const retry = outcome.state === 'retry' && attempts < maxAttempts
  return {
    state: outcome.state === 'retry' && !retry ? 'failed' : outcome.state,
    nextAt: retry && outcome.state === 'retry' ? now + outcome.delay : now,
    messageId: outcome.state === 'accepted' ? outcome.providerId : null,
  }
}

/** The environment and the account sender cannot be selected by a request. */
export function volunteerEmailTransport(env: Record<string, unknown>, environment: 'development' | 'production') {
  const binding = env.AUTH_EMAIL as Pick<SendEmail, 'send'> | undefined
  const origin = hostedAuthOrigins[environment]
  if (env.APP_ENV !== environment || env.AUTH_ORIGIN !== origin || env.AUTH_RP_ID !== new URL(origin).hostname || typeof binding?.send !== 'function') return
  let sender: string
  try { sender = deliveryMailbox(env.AUTH_EMAIL_FROM) } catch { return }
  const send = binding.send.bind(binding)
  return { origin, async send(recipient: string, subject: string, text: string): Promise<DeliveryOutcome> {
    let to: string
    try { to = deliveryMailbox(recipient) } catch { return { state: 'failed' } }
    let stopTimeout: (() => void) | undefined
    try {
      const submission = send({ from: { email: sender, name: 'Ovelle' }, to: { email: to, name: '' }, subject, text })
      const result = await Promise.race([
        submission,
        new Promise<undefined>(resolve => {
          const timer = setTimeout(resolve, sendTimeout)
          stopTimeout = () => clearTimeout(timer)
        }),
      ])
      const providerId = acceptedEmailMessageId(result?.messageId)
      return providerId ? { state: 'accepted', providerId } : { state: 'unknown' }
    } catch (error) {
      return rejected(error)
    } finally {
      stopTimeout?.()
    }
  } }
}

export function volunteerEmailRuntime(env: Record<string, unknown>, environment: 'development' | 'production'): VolunteerEmailSender | undefined {
  if (env.VOLUNTEER_EMAIL_ENABLED !== 'true') return
  const transport = volunteerEmailTransport(env, environment)
  if (!transport) return
  return async (recipient, row) => {
    let startsAt: string
    let occurredAt: string
    try {
      startsAt = new Date(row.startsAt).toISOString()
      occurredAt = new Date(row.occurredAt).toISOString()
    } catch { return { state: 'failed' } }
    const subject = subjects[row.kind]
    const minutes = row.approvedMinutes === null ? '' : `\nApproved time: ${row.approvedMinutes} minutes.`
    return transport.send(recipient, subject,
      `${subject}\n\nShift: ${row.title}\nScheduled start (UTC): ${startsAt}\nUpdate recorded (UTC): ${occurredAt}${minutes}\n\nView your current shifts and manage email updates at ${transport.origin}/volunteer`)
  }
}

/** Cron deliveries use an atomic claim independent of the event creator's request. */
export async function runVolunteerEmailDelivery(db: D1Database, send: VolunteerEmailSender, clock = Date.now) {
  const now = clock()
  // A previous invocation may have ended after submission and before its receipt.
  await db.prepare(`UPDATE volunteer_email_outbox SET state='unknown',updated_at=?
    WHERE id IN (SELECT id FROM volunteer_email_outbox WHERE state='sending' AND updated_at<=?
      ORDER BY updated_at,id LIMIT ?)`).bind(now, now - volunteerEmailClaimTimeout, volunteerEmailBatchSize).run()
  const { results } = await db.prepare(`SELECT id FROM volunteer_email_outbox
    WHERE state IN ('queued','retry') AND next_attempt_at<=?
    ORDER BY next_attempt_at,id LIMIT ?`).bind(now, volunteerEmailBatchSize).all<{ id: number }>()
  for (const { id } of results) {
    const row = await db.prepare(`UPDATE volunteer_email_outbox SET state='sending',attempts=attempts+1,updated_at=?
      WHERE id=? AND state IN ('queued','retry') AND next_attempt_at<=?
      RETURNING id,recipient_account_id AS recipientAccountId,preference_id AS preferenceId,
        kind,shift_title AS title,service_starts_at AS startsAt,created_at AS occurredAt,approved_minutes AS approvedMinutes,attempts`)
      .bind(clock(), id, now).first<ClaimedEmail>()
    if (!row) continue
    const recipient = await db.prepare(`SELECT recipient_email FROM volunteer_email_recipients
      WHERE account_id=? AND preference_id=?`).bind(row.recipientAccountId, row.preferenceId).first<string>('recipient_email')
    let outcome: DeliveryOutcome | { state: 'skipped' } = { state: 'skipped' }
    if (recipient) {
      try { outcome = await send(recipient, row) } catch { outcome = { state: 'unknown' } }
    }
    const completedAt = clock()
    const { state, nextAt, messageId } = emailOutcomeState(outcome, row.attempts, completedAt)
    await db.prepare(`UPDATE volunteer_email_outbox SET state=?,updated_at=?,next_attempt_at=?,provider_message_id=?
      WHERE id=? AND state='sending' AND attempts=?`)
      .bind(state, completedAt, nextAt, messageId, id, row.attempts).run()
  }
}

export async function runScheduledVolunteerEmail(env: Record<string, unknown> & { DB: D1Database }, environment: 'development' | 'production') {
  const sender = volunteerEmailRuntime(env, environment)
  if (sender) await runVolunteerEmailDelivery(env.DB, sender)
}
