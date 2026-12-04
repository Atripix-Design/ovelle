import type { D1Database } from '@cloudflare/workers-types'
import { emailOutcomeState, volunteerEmailBatchSize, volunteerEmailClaimTimeout, volunteerEmailTransport } from './placement-email-delivery'
import type { DeliveryOutcome } from './placement-email-delivery'

export function recognitionEmailRuntime(env: Record<string, unknown>, environment: 'development' | 'production') {
  return env.VOLUNTEER_RECOGNITION_ENABLED === 'true' ? volunteerEmailTransport(env, environment) : undefined
}

export async function runRecognitionDelivery(db: D1Database, transport: NonNullable<ReturnType<typeof recognitionEmailRuntime>>, clock = Date.now) {
  const now = clock()
  await db.prepare(`UPDATE volunteer_recognition_outbox SET state='unknown',updated_at=?
    WHERE id IN (SELECT id FROM volunteer_recognition_outbox WHERE state='sending' AND updated_at<=?
      ORDER BY updated_at,id LIMIT ?)`).bind(now, now - volunteerEmailClaimTimeout, volunteerEmailBatchSize).run()
  const { results } = await db.prepare(`SELECT id FROM volunteer_recognition_outbox
    WHERE state IN ('queued','retry') AND next_attempt_at<=? ORDER BY next_attempt_at,id LIMIT ?`)
    .bind(now, volunteerEmailBatchSize).all<{ id: number }>()
  for (const { id } of results) {
    const claim = await db.prepare(`UPDATE volunteer_recognition_outbox SET state='sending',attempts=attempts+1,updated_at=?
      WHERE id=? AND state IN ('queued','retry') AND next_attempt_at<=?
      RETURNING attempts,milestone_hours AS hours`).bind(clock(), id, now).first<{ attempts: number; hours: number }>()
    if (!claim) continue
    // A correction, changed identity or withdrawn consent before dispatch cancels a private message.
    const optedIn = await db.prepare(`SELECT r.recipient_email AS email,o.name AS organization
      FROM volunteer_recognition_outbox q
      JOIN volunteer_recognition_recipients r ON r.organization_id=q.organization_id AND r.person_id=q.person_id
        AND r.account_id=q.recipient_account_id AND r.preference_id=q.preference_id
      JOIN volunteer_recognition_approved t ON t.organization_id=q.organization_id AND t.person_id=q.person_id
      JOIN organizations o ON o.id=q.organization_id
      WHERE q.id=? AND q.state='sending' AND t.minutes>=q.milestone_hours*60`)
      .bind(id).first<{ email: string; organization: string }>()
    let result: DeliveryOutcome | { state: 'skipped' } = { state: 'skipped' }
    if (optedIn) {
      try {
        result = await transport.send(optedIn.email, 'Thank you for volunteering',
          `${optedIn.organization} thanks you for reaching ${claim.hours} approved service hours.\n\nManage appreciation emails at ${transport.origin}/volunteer`)
      } catch { result = { state: 'unknown' } }
    }
    const completedAt = clock()
    const { state, nextAt, messageId } = emailOutcomeState(result, claim.attempts, completedAt)
    await db.prepare(`UPDATE volunteer_recognition_outbox SET state=?,updated_at=?,next_attempt_at=?,provider_message_id=?
      WHERE id=? AND state='sending' AND attempts=?`).bind(state, completedAt, nextAt, messageId, id, claim.attempts).run()
  }
}
