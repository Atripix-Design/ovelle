import { deliveryMailbox } from '../auth/mail'
import { liveSessionCondition } from '../auth/sessions'
import type { CommandContext } from '../contracts'
import { guardedBatch } from '../db'
import { Stage0Error } from '../errors'

export async function volunteerEmailPreferences(ctx: CommandContext, available: boolean) {
  const session = liveSessionCondition(ctx.principal, ctx.clock.now())
  const recipient = await ctx.db.prepare(`SELECT 1 FROM volunteer_email_recipients
    WHERE account_id=? AND (${session.sql})`).bind(ctx.principal.accountId, ...session.values).first()
  // Negative scheduled IDs keep existing numeric activity IDs distinct.
  const { results: activity } = await ctx.db.prepare(`SELECT id,kind,title,state,occurredAt FROM (
      SELECT id,kind,shift_title AS title,state,created_at AS occurredAt
      FROM volunteer_email_outbox WHERE recipient_account_id=? AND (${session.sql})
      UNION ALL
      SELECT -id,kind,shift_title,state,created_at FROM volunteer_scheduled_email_outbox
      WHERE recipient_account_id=? AND (${session.sql})
    ) ORDER BY occurredAt DESC,id DESC LIMIT 20`)
    .bind(ctx.principal.accountId, ...session.values, ctx.principal.accountId, ...session.values).all()
  return { available, enabled: recipient !== null, activity }
}

const preferenceTables = {
  updates: { preference: 'volunteer_email_preferences', outboxes: ['volunteer_email_outbox', 'volunteer_scheduled_email_outbox'] },
  recognition: { preference: 'volunteer_recognition_preferences', outboxes: ['volunteer_recognition_outbox'] },
} as const

async function setEmailConsent(ctx: CommandContext, enabled: unknown, available: boolean, purpose: keyof typeof preferenceTables) {
  const { preference, outboxes } = preferenceTables[purpose]
  if (typeof enabled !== 'boolean') throw new Stage0Error('invalid_input')
  if (enabled && !available) throw new Stage0Error('configuration')
  const accountId = ctx.principal.accountId
  const now = ctx.clock.now()
  const session = liveSessionCondition(ctx.principal, now)
  if (!enabled) {
    await guardedBatch(ctx, session.sql, session.values, [
      ctx.db.prepare(`DELETE FROM ${preference} WHERE account_id=?`).bind(accountId),
      ...outboxes.map(outbox => ctx.db.prepare(`UPDATE ${outbox} SET state='skipped',updated_at=?
        WHERE recipient_account_id=? AND state IN ('queued','retry')`).bind(now, accountId)),
    ])
  } else {
    const recipient = await ctx.db.prepare(`SELECT email FROM accounts WHERE id=? AND email_verified_at IS NOT NULL
      AND (${session.sql})`).bind(accountId, ...session.values).first<string>('email')
    if (!recipient) throw new Stage0Error('not_found')
    // Keep the account's exact address for consent comparison and validate it as a single mailbox.
    deliveryMailbox(recipient)
    await guardedBatch(ctx, `(${session.sql}) AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND email=?
      AND email_verified_at IS NOT NULL AND disabled_at IS NULL)`, [...session.values, accountId, recipient], [
      ctx.db.prepare(`INSERT INTO ${preference} (account_id,preference_id,recipient_email,opted_in_at)
        VALUES (?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET preference_id=excluded.preference_id,
        recipient_email=excluded.recipient_email,opted_in_at=excluded.opted_in_at
        WHERE ${preference}.recipient_email<>excluded.recipient_email`)
        .bind(accountId, ctx.ids.next(), recipient, now),
    ])
  }
}

export async function setVolunteerEmailPreference(ctx: CommandContext, enabled: unknown, available: boolean) {
  await setEmailConsent(ctx, enabled, available, 'updates')
  return volunteerEmailPreferences(ctx, available)
}

export async function recognitionEmailPreference(ctx: CommandContext, available: boolean) {
  const session = liveSessionCondition(ctx.principal, ctx.clock.now())
  const consent = await ctx.db.prepare(`SELECT 1 FROM volunteer_recognition_preferences p JOIN accounts a
    ON a.id=p.account_id AND a.email=p.recipient_email
    WHERE p.account_id=? AND a.disabled_at IS NULL AND a.email_verified_at IS NOT NULL AND (${session.sql})`)
    .bind(ctx.principal.accountId, ...session.values).first()
  return { available, enabled: consent !== null }
}

export async function setRecognitionEmailPreference(ctx: CommandContext, enabled: unknown, available: boolean) {
  await setEmailConsent(ctx, enabled, available, 'recognition')
  return recognitionEmailPreference(ctx, available)
}
