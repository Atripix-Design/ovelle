import { deliveryMailbox } from '../auth/mail'
import { liveSessionCondition } from '../auth/sessions'
import type { CommandContext } from '../contracts'
import { guardedBatch } from '../db'
import { Stage0Error } from '../errors'

export async function volunteerEmailPreferences(ctx: CommandContext, available: boolean) {
  const session = liveSessionCondition(ctx.principal, ctx.clock.now())
  const recipient = await ctx.db.prepare(`SELECT 1 FROM volunteer_email_recipients
    WHERE account_id=? AND (${session.sql})`).bind(ctx.principal.accountId, ...session.values).first()
  const { results: activity } = await ctx.db.prepare(`SELECT id,kind,shift_title AS title,state,created_at AS occurredAt
    FROM volunteer_email_outbox WHERE recipient_account_id=? AND (${session.sql})
    ORDER BY created_at DESC,id DESC LIMIT 20`).bind(ctx.principal.accountId, ...session.values).all()
  return { available, enabled: recipient !== null, activity }
}

export async function setVolunteerEmailPreference(ctx: CommandContext, enabled: unknown, available: boolean) {
  if (typeof enabled !== 'boolean') throw new Stage0Error('invalid_input')
  if (enabled && !available) throw new Stage0Error('configuration')
  const accountId = ctx.principal.accountId
  const now = ctx.clock.now()
  const session = liveSessionCondition(ctx.principal, now)
  if (!enabled) {
    await guardedBatch(ctx, session.sql, session.values, [
      ctx.db.prepare('DELETE FROM volunteer_email_preferences WHERE account_id=?').bind(accountId),
      ctx.db.prepare(`UPDATE volunteer_email_outbox SET state='skipped',updated_at=?
        WHERE recipient_account_id=? AND state IN ('queued','retry')`).bind(now, accountId),
    ])
  } else {
    const recipient = await ctx.db.prepare(`SELECT email FROM accounts WHERE id=? AND email_verified_at IS NOT NULL
      AND (${session.sql})`).bind(accountId, ...session.values).first<string>('email')
    if (!recipient) throw new Stage0Error('not_found')
    // Keep the account's exact address for consent comparison and validate it as a single mailbox.
    deliveryMailbox(recipient)
    await guardedBatch(ctx, `(${session.sql}) AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND email=?
      AND email_verified_at IS NOT NULL AND disabled_at IS NULL)`, [...session.values, accountId, recipient], [
      ctx.db.prepare(`INSERT INTO volunteer_email_preferences (account_id,preference_id,recipient_email,opted_in_at)
        VALUES (?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET preference_id=excluded.preference_id,
        recipient_email=excluded.recipient_email,opted_in_at=excluded.opted_in_at
        WHERE volunteer_email_preferences.recipient_email<>excluded.recipient_email`)
        .bind(accountId, ctx.ids.next(), recipient, now),
    ])
  }
  return volunteerEmailPreferences(ctx, available)
}
