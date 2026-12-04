import { liveSessionCondition, loadLiveSession } from '../auth/sessions'
import type { CommandContext } from '../contracts'
import { guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import type { CalendarProvider } from './calendar-invitation-provider'

/** Supplied by the trusted calendar authorization adapter after verifying the
 * OAuth transaction and organizer calendar. Never read from an HTTP body. */
export type VerifiedCalendarOrganizer = {
  organizationId: string
  accountId: string
  provider: CalendarProvider
  connectionId: string
  calendarId: string
}

function owner(ctx: CommandContext, organizationId: string) {
  const session = liveSessionCondition(ctx.principal, ctx.clock.now())
  return {
    sql: `(${session.sql}) AND EXISTS(SELECT 1 FROM organizations o
      JOIN organization_memberships m ON m.organization_id=o.id AND m.account_id=o.owner_account_id AND m.state='active'
      JOIN stage0_live_sessions s ON s.id=? AND s.assurance='passkey'
      WHERE o.id=? AND o.owner_account_id=?)`,
    values: [...session.values, ctx.principal.sessionId, organizationId, ctx.principal.accountId],
  }
}

/** One stable organizer identity per organization. Replaying provider
 * authorization cannot replace an organizer with potential remote events. */
export async function registerCalendarOrganizer(ctx: CommandContext, verified: VerifiedCalendarOrganizer) {
  if (verified.accountId !== ctx.principal.accountId) throw new Stage0Error('forbidden')
  if (!['google', 'microsoft'].includes(verified.provider) || !verified.connectionId.trim() || verified.connectionId.length > 256
    || !verified.calendarId.trim() || verified.calendarId.length > 1024 || /[\p{Cc}]/u.test(verified.connectionId + verified.calendarId)) {
    throw new Stage0Error('invalid_input')
  }
  await loadLiveSession(ctx, ctx.principal)
  const authority = owner(ctx, verified.organizationId)
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${authority.sql}`).bind(...authority.values).first()) throw new Stage0Error('not_found')
  const key = [verified.organizationId, verified.accountId, verified.provider, verified.connectionId, verified.calendarId]
  await guardedBatch(ctx, `(${authority.sql}) AND (NOT EXISTS(SELECT 1 FROM volunteer_calendar_organizers WHERE organization_id=?)
    OR EXISTS(SELECT 1 FROM volunteer_calendar_organizers WHERE organization_id=? AND account_id=? AND provider=? AND connection_id=? AND calendar_id=?))`,
  [...authority.values, verified.organizationId, ...key], [
    ctx.db.prepare(`INSERT INTO volunteer_calendar_organizers
      (organization_id,account_id,provider,connection_id,calendar_id,enabled,version)
      VALUES (?,?,?,?,?,0,1) ON CONFLICT(organization_id) DO NOTHING`).bind(...key),
  ])
}

/** An owner opt-out stops new invites and retains the organizer for removal
 * of future invitations it already owns. */
export async function setCalendarOrganizerEnabled(ctx: CommandContext, organizationId: string, enabled: boolean) {
  if (typeof enabled !== 'boolean') throw new Stage0Error('invalid_input')
  const authority = owner(ctx, organizationId)
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${authority.sql}`).bind(...authority.values).first()) throw new Stage0Error('not_found')
  await guardedBatch(ctx, `(${authority.sql}) AND EXISTS(SELECT 1 FROM volunteer_calendar_organizers WHERE organization_id=? AND account_id=?)`,
    [...authority.values, organizationId, ctx.principal.accountId], [
      ctx.db.prepare(`UPDATE volunteer_calendar_organizers SET enabled=?,version=version+1
        WHERE organization_id=? AND account_id=? AND enabled<>?`).bind(Number(enabled), organizationId, ctx.principal.accountId, Number(enabled)),
    ])
}

/** A volunteer may authorize invitations to their own verified mailbox after
 * accepting a placement in this organization. Revocation keeps the delivery
 * history so the existing provider event can be canceled. */
export async function setCalendarInvitationConsent(ctx: CommandContext, organizationId: string, enabled: boolean) {
  if (typeof enabled !== 'boolean') throw new Stage0Error('invalid_input')
  const accountId = ctx.principal.accountId
  const session = liveSessionCondition(ctx.principal, ctx.clock.now())
  const placement = `EXISTS(SELECT 1 FROM volunteer_portal_invitations WHERE organization_id=? AND account_id=? AND assignment_id IS NOT NULL)`
  const email = await ctx.db.prepare(`SELECT email FROM accounts WHERE id=? AND disabled_at IS NULL
    AND email_verified_at IS NOT NULL AND (${session.sql}) AND ${placement}`)
    .bind(accountId, ...session.values, organizationId, accountId).first<string>('email')
  if (!email) throw new Stage0Error('not_found')
  await guardedBatch(ctx, `(${session.sql}) AND ${placement} AND EXISTS(SELECT 1 FROM accounts WHERE id=?
    AND email=? AND email_verified_at IS NOT NULL AND disabled_at IS NULL)`,
  [...session.values, organizationId, accountId, accountId, email], [
    ctx.db.prepare(`INSERT INTO volunteer_calendar_invitation_consents(organization_id,account_id,email,enabled) VALUES (?,?,?,?)
      ON CONFLICT (organization_id,account_id) DO UPDATE SET email=excluded.email,enabled=excluded.enabled`).bind(organizationId, accountId, email, Number(enabled)),
  ])
}
