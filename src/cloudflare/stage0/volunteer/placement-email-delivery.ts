import type { D1Database, SendEmail } from '@cloudflare/workers-types'
import { acceptedEmailMessageId, deliveryMailbox } from '../auth/mail'
import { secretPattern } from '../auth/secrets'
import { hostedAuthOrigins } from '../config'
import { queuePlacementReminders } from './placement-email-events'
import { activePortalInvitation, portalReplacementJoins } from './portal-invitation-policy'

const minute = 60_000
export const volunteerEmailBatchSize = 12
const maxAttempts = 3
export const volunteerEmailClaimTimeout = 15 * minute
const sendTimeout = 10_000

const subjects = {
  shift_confirmed: 'Volunteer shift confirmed',
  shift_changed: 'Volunteer shift updated',
  shift_canceled: 'Volunteer shift canceled',
  shift_reminder: 'Volunteer shift reminder',
  waitlist_offer: 'Volunteer waitlist offer',
  hours_approved: 'Volunteer hours approved',
  hours_adjusted: 'Volunteer hours adjusted',
  hours_clarification: 'Volunteer hours need clarification',
  hours_declined: 'Volunteer hours declined',
} as const

type ClaimedEmail = {
  id: number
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

type DeliveryRecipient = { email: string; offerReference: string | null; offerDeadline: number | null }
const outboxes = { ordinary: 'volunteer_email_outbox', scheduled: 'volunteer_scheduled_email_outbox' } as const
type OutboxKind = keyof typeof outboxes
type VolunteerEmailSender = (recipient: string, row: ClaimedEmail & Omit<DeliveryRecipient, 'email'>) => Promise<DeliveryOutcome>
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
    const portal = `${transport.origin}/volunteer`
    const subject = subjects[row.kind]
    let text: string
    try {
      const startsAt = new Date(row.startsAt).toISOString()
      const occurredAt = new Date(row.occurredAt).toISOString()
      const minutes = row.approvedMinutes === null ? '' : `\nApproved time: ${row.approvedMinutes} minutes.`
      const details = `${subject}\n\nShift: ${row.title}\nScheduled start (UTC): ${startsAt}\nUpdate recorded (UTC): ${occurredAt}${minutes}`
      if (row.kind === 'waitlist_offer') {
        if (row.offerDeadline === null || !row.offerReference || !secretPattern.test(row.offerReference)) return { state: 'failed' }
        const deadline = new Date(row.offerDeadline).toISOString()
        text = `${details}\nOffer expires (UTC): ${deadline}\n\nSign in to review and accept the offer at ${portal}#${row.offerReference}`
      } else {
        text = `${details}\n\nView your current shifts and manage email updates at ${portal}`
      }
    } catch { return { state: 'failed' } }
    return transport.send(recipient, subject, text)
  }
}

// Recheck delivery eligibility after claiming. A stale reminder or offer
// stays in activity history without being passed to the email provider.
function eligibleRecipient(db: D1Database, source: OutboxKind, id: number, now: number) {
  if (source === 'ordinary') {
    return db.prepare(`SELECT recipient.recipient_email AS email,NULL AS offerReference,NULL AS offerDeadline
      FROM volunteer_email_outbox x
      JOIN volunteer_email_recipients recipient ON recipient.account_id=x.recipient_account_id AND recipient.preference_id=x.preference_id
      WHERE x.id=? AND x.state='sending'`).bind(id).first<DeliveryRecipient>()
  }
  return db.prepare(`SELECT recipient.recipient_email AS email,x.offer_reference AS offerReference,
      MIN(i.expires_at,replacement.expires_at,o.starts_at) AS offerDeadline
    FROM volunteer_scheduled_email_outbox x
    JOIN volunteer_email_recipients recipient ON recipient.account_id=x.recipient_account_id AND recipient.preference_id=x.preference_id
    LEFT JOIN volunteer_portal_invitations i ON i.id=x.invitation_id AND i.organization_id=x.organization_id
    LEFT JOIN volunteer_occurrences o ON o.organization_id=i.organization_id AND o.id=i.occurrence_id
    ${portalReplacementJoins}
    WHERE x.id=? AND x.state='sending'
      AND (x.kind<>'waitlist_offer' OR (link.offer_id=x.event_key AND i.assignment_id IS NULL AND ${activePortalInvitation}))
      AND (x.kind<>'shift_reminder' OR EXISTS(
        SELECT 1 FROM volunteer_assignments a
        JOIN volunteer_occurrences shift ON shift.organization_id=a.organization_id AND shift.id=a.occurrence_id
        JOIN volunteer_placement_notices n ON n.organization_id=a.organization_id AND n.assignment_id=a.id
          AND n.sequence=(SELECT MAX(latest.sequence) FROM volunteer_placement_notices latest
            WHERE latest.organization_id=a.organization_id AND latest.assignment_id=a.id)
        WHERE a.organization_id=x.organization_id AND a.id=x.assignment_id AND a.status='confirmed'
          AND shift.status='published' AND shift.starts_at>? AND shift.starts_at=x.service_starts_at AND shift.title=x.shift_title
          AND n.kind<>'canceled' AND CAST(n.sequence AS TEXT)=x.event_key
      ))`).bind(id, now, now, now, now).first<DeliveryRecipient>()
}

/** Cron deliveries use an atomic claim independent of the event creator's request. */
export async function runVolunteerEmailDelivery(db: D1Database, send: VolunteerEmailSender, clock = Date.now) {
  const now = clock()
  await queuePlacementReminders(db, now, volunteerEmailBatchSize)
  // A previous invocation may have ended after submission and before its receipt.
  await db.batch(Object.values(outboxes).map(table => db.prepare(`UPDATE ${table} SET state='unknown',updated_at=?
    WHERE id IN (SELECT id FROM ${table} WHERE state='sending' AND updated_at<=?
      ORDER BY updated_at,id LIMIT ?)`).bind(now, now - volunteerEmailClaimTimeout, volunteerEmailBatchSize)))
  const { results } = await db.prepare(`SELECT id,source FROM (
    SELECT * FROM (SELECT id,next_attempt_at,'ordinary' AS source FROM volunteer_email_outbox
      WHERE state IN ('queued','retry') AND next_attempt_at<=? ORDER BY next_attempt_at,id LIMIT ?)
    UNION ALL
    SELECT * FROM (SELECT id,next_attempt_at,'scheduled' AS source FROM volunteer_scheduled_email_outbox
      WHERE state IN ('queued','retry') AND next_attempt_at<=? ORDER BY next_attempt_at,id LIMIT ?)
  ) ORDER BY next_attempt_at,source,id LIMIT ?`).bind(
    now, volunteerEmailBatchSize, now, volunteerEmailBatchSize, volunteerEmailBatchSize,
  ).all<{ id: number; source: OutboxKind }>()
  for (const { id, source } of results) {
    const table = outboxes[source]
    const approvedMinutes = source === 'ordinary' ? 'approved_minutes' : 'NULL'
    const row = await db.prepare(`UPDATE ${table} SET state='sending',attempts=attempts+1,updated_at=?
      WHERE id=? AND state IN ('queued','retry') AND next_attempt_at<=?
      RETURNING id,kind,shift_title AS title,service_starts_at AS startsAt,created_at AS occurredAt,${approvedMinutes} AS approvedMinutes,attempts`)
      .bind(clock(), id, now).first<ClaimedEmail>()
    if (!row) continue
    const recipient = await eligibleRecipient(db, source, row.id, clock())
    let outcome: DeliveryOutcome | { state: 'skipped' } = { state: 'skipped' }
    if (recipient) {
      try { outcome = await send(recipient.email, { ...row, offerReference: recipient.offerReference, offerDeadline: recipient.offerDeadline }) } catch { outcome = { state: 'unknown' } }
    }
    const completedAt = clock()
    const { state, nextAt, messageId } = emailOutcomeState(outcome, row.attempts, completedAt)
    await db.prepare(`UPDATE ${table} SET state=?,updated_at=?,next_attempt_at=?,provider_message_id=?
      WHERE id=? AND state='sending' AND attempts=?`)
      .bind(state, completedAt, nextAt, messageId, id, row.attempts).run()
  }
}

export async function runScheduledVolunteerEmail(env: Record<string, unknown> & { DB: D1Database }, environment: 'development' | 'production') {
  const sender = volunteerEmailRuntime(env, environment)
  if (sender) await runVolunteerEmailDelivery(env.DB, sender)
}
