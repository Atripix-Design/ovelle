import type { D1Database } from '@cloudflare/workers-types'
import { liveSessionCondition, loadLiveSession } from '../auth/sessions'
import type { CommandContext } from '../contracts'
import { guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import type { CalendarProvider } from './calendar-invitation-provider'

export const calendarOwnerPasskeyWindow = 300_000

/** Supplied by the trusted calendar authorization adapter after verifying the
 * OAuth transaction and organizer calendar. Never read from an HTTP body. */
export type VerifiedCalendarOrganizer = {
  organizationId: string
  accountId: string
  provider: CalendarProvider
  connectionId: string
  calendarId: string
}
type OrganizerActivationProvider = Readonly<{
  provider: CalendarProvider; identityConnectionId: string; clientId: string; version: number; vault: { keyVersion: string }
}>

function owner(ctx: CommandContext, organizationId: string) {
  const now = ctx.clock.now()
  const session = liveSessionCondition(ctx.principal, now)
  return {
    sql: `(${session.sql}) AND EXISTS(SELECT 1 FROM organizations o
      JOIN organization_memberships m ON m.organization_id=o.id AND m.account_id=o.owner_account_id AND m.state='active'
      JOIN stage0_live_sessions s ON s.id=? AND s.assurance='passkey' AND s.passkey_verified_at>? AND s.passkey_verified_at<=?
      WHERE o.id=? AND o.owner_account_id=?)`,
    values: [...session.values, ctx.principal.sessionId, now - calendarOwnerPasskeyWindow, now, organizationId, ctx.principal.accountId],
  }
}

/** Discovery exposes only the current owner's rollout-enabled organizations.
 * A live browser session can discover where to verify its passkey without
 * gaining the recent passkey authority required by organizer commands. */
export async function listCalendarOrganizerOrganizations(ctx: CommandContext, enabled: ReadonlySet<string>) {
  const now = ctx.clock.now()
  const session = liveSessionCondition(ctx.principal, now)
  const { results } = await ctx.db.prepare(`SELECT o.id, o.name FROM organizations o
    JOIN organization_memberships m ON m.organization_id=o.id AND m.account_id=o.owner_account_id AND m.state='active'
    WHERE o.owner_account_id=? AND o.id IN (SELECT value FROM json_each(?)) AND (${session.sql})
    ORDER BY o.name, o.id`).bind(ctx.principal.accountId, JSON.stringify([...enabled]), ...session.values).all<{ id: string; name: string }>()
  const at = ctx.principal.passkeyVerifiedAt
  const verified = ctx.principal.assurance === 'passkey' && at !== null && at > now - calendarOwnerPasskeyWindow && at <= now
  return { organizations: results, verified }
}

type OrganizerState = 'inactive' | 'active' | 'draining' | 'authorization_lost'

export const calendarOrganizerOutstanding = (time = '?') => `SELECT 1 FROM volunteer_calendar_invitation_deliveries d
  WHERE d.organization_id=o.organization_id AND d.organizer_epoch=o.epoch
    AND (d.create_pending=1 OR d.lease_until>${time} OR (d.remote_event_id IS NOT NULL AND d.remote_starts_at>${time}))`

/** Use only in a batch guarded by organizer authority and replacement policy. */
export function calendarOrganizerUpsert(db: D1Database, verified: VerifiedCalendarOrganizer) {
  return db.prepare(`INSERT INTO volunteer_calendar_organizers AS o
      (organization_id,account_id,provider,connection_id,calendar_id,state,epoch,version)
      VALUES (?,?,?,?,?,'inactive',1,1)
      ON CONFLICT(organization_id) DO UPDATE SET account_id=excluded.account_id,provider=excluded.provider,
        connection_id=excluded.connection_id,calendar_id=excluded.calendar_id,state='inactive',
        epoch=o.epoch+1,version=o.version+1
      WHERE NOT (o.account_id=excluded.account_id AND o.provider=excluded.provider
        AND o.connection_id=excluded.connection_id AND o.calendar_id=excluded.calendar_id)`)
    .bind(verified.organizationId, verified.accountId, verified.provider, verified.connectionId, verified.calendarId)
}

/** One organizer identity per organization. Older event references stay in
 * their original epoch, so replacement never inherits another calendar's IDs. */
export async function registerCalendarOrganizer(ctx: CommandContext, verified: VerifiedCalendarOrganizer) {
  if (verified.accountId !== ctx.principal.accountId) throw new Stage0Error('forbidden')
  if (!['google', 'microsoft'].includes(verified.provider) || !verified.connectionId.trim() || verified.connectionId.length > 256
    || !verified.calendarId.trim() || verified.calendarId.length > 1024 || /[\p{Cc}]/u.test(verified.connectionId + verified.calendarId)) {
    throw new Stage0Error('invalid_input')
  }
  await loadLiveSession(ctx, ctx.principal)
  const authority = owner(ctx, verified.organizationId)
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${authority.sql}`).bind(...authority.values).first()) throw new Stage0Error('not_found')
  const now = ctx.clock.now()
  const key = [verified.organizationId, verified.accountId, verified.provider, verified.connectionId, verified.calendarId]
  await guardedBatch(ctx, `(${authority.sql}) AND NOT EXISTS(SELECT 1 FROM volunteer_calendar_organizers o
    WHERE o.organization_id=? AND NOT (o.account_id=? AND o.provider=? AND o.connection_id=? AND o.calendar_id=?)
      AND (o.state='active' OR EXISTS(${calendarOrganizerOutstanding()})))`,
  [...authority.values, ...key, now, now], [calendarOrganizerUpsert(ctx.db, verified)])
}

/** Opt-out drains the existing organizer. Only the same, still-authorized
 * owner can reactivate it, and only once withdrawal has finished. */
export async function setCalendarOrganizerEnabled(ctx: CommandContext, organizationId: string, enabled: boolean,
  configured?: readonly OrganizerActivationProvider[]) {
  if (typeof enabled !== 'boolean') throw new Stage0Error('invalid_input')
  const authority = owner(ctx, organizationId)
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${authority.sql}`).bind(...authority.values).first()) throw new Stage0Error('not_found')
  const now = ctx.clock.now()
  const expectedState = enabled
    ? `AND o.account_id=? AND (o.state='active' OR (o.state IN ('inactive','draining') AND NOT EXISTS(${calendarOrganizerOutstanding()})))`
    : ''
  const providers = enabled && configured ? configured : []
  const durable = enabled && configured ? `AND EXISTS(SELECT 1 FROM volunteer_calendar_organizer_credentials c
      JOIN stage0_trusted_identities i ON i.id=c.identity_id AND i.account_id=c.account_id AND i.provider=c.provider
        AND i.client_id=c.client_id AND i.version=c.identity_version AND i.connection_version=c.identity_connection_version
      WHERE c.organization_id=o.organization_id AND c.account_id=o.account_id AND c.provider=o.provider AND c.calendar_id=o.calendar_id
        AND c.connection_id=o.connection_id AND c.organizer_epoch=o.epoch AND c.revoked_at IS NULL AND c.retired_at IS NULL
        AND (${providers.length ? providers.map(() => '(c.provider=? AND c.client_id=? AND c.configuration_version=? AND c.key_version=? AND i.connection_id=? AND i.connection_version=c.configuration_version)').join(' OR ') : '0'}))` : ''
  await guardedBatch(ctx, `(${authority.sql}) AND EXISTS(SELECT 1 FROM volunteer_calendar_organizers o WHERE o.organization_id=? ${expectedState} ${durable})`,
    [...authority.values, organizationId, ...(enabled ? [ctx.principal.accountId, now, now] : []),
      ...providers.flatMap(settings => [settings.provider, settings.clientId, settings.version, settings.vault.keyVersion, settings.identityConnectionId])], [
      ctx.db.prepare(`UPDATE volunteer_calendar_organizers SET state=?,version=version+1
        WHERE organization_id=? AND state NOT IN (?,'authorization_lost')`)
        .bind(enabled ? 'active' : 'draining', organizationId, enabled ? 'active' : 'draining'),
    ])
}

/** Report unresolved calendar work without exposing provider tokens or event IDs. */
export async function getCalendarOrganizerStatus(ctx: CommandContext, organizationId: string) {
  const authority = owner(ctx, organizationId)
  const now = ctx.clock.now()
  const row = await ctx.db.prepare(`SELECT o.state,
    EXISTS(${calendarOrganizerOutstanding()}) AS outstanding,
    EXISTS(SELECT 1 FROM organizations g
      JOIN accounts a ON a.id=g.owner_account_id AND a.disabled_at IS NULL
      JOIN organization_memberships m ON m.organization_id=g.id AND m.account_id=a.id AND m.state='active'
      WHERE g.id=o.organization_id AND g.owner_account_id=o.account_id) AS authorized
    FROM organizations root LEFT JOIN volunteer_calendar_organizers o ON o.organization_id=root.id WHERE root.id=? AND (${authority.sql})`)
    .bind(now, now, organizationId, ...authority.values).first<{ state: OrganizerState | null; outstanding: number; authorized: number }>()
  if (!row) throw new Stage0Error('not_found')
  if (row.state === null) return { state: 'unconfigured', outstanding: false }
  const outstanding = row.outstanding === 1
  const state = !row.authorized ? 'authorization_lost' : row.state === 'draining' && !outstanding ? 'drained' : row.state
  return { state, outstanding }
}

function calendarConsentScope(ctx: Pick<CommandContext, 'clock' | 'principal'>, organizationId: string) {
  const accountId = ctx.principal.accountId
  const session = liveSessionCondition(ctx.principal, ctx.clock.now())
  return {
    sql: `a.id=? AND a.disabled_at IS NULL AND a.email_verified_at IS NOT NULL AND (${session.sql})
      AND EXISTS(SELECT 1 FROM volunteer_portal_invitations p
        WHERE p.organization_id=? AND p.account_id=a.id AND p.assignment_id IS NOT NULL)`,
    values: [accountId, ...session.values, organizationId],
  }
}

/** An accepted placement establishes the scope. Consent still belongs to the
 * current verified mailbox, so a preference from an older address is off. */
export async function getCalendarInvitationConsent(ctx: Pick<CommandContext, 'db' | 'clock' | 'principal'>, organizationId: string) {
  const scope = calendarConsentScope(ctx, organizationId)
  const enabled = await ctx.db.prepare(`SELECT EXISTS(SELECT 1 FROM volunteer_calendar_invitation_consents c
      WHERE c.organization_id=? AND c.account_id=a.id AND c.email=a.email AND c.enabled=1) AS enabled
    FROM accounts a WHERE ${scope.sql}`).bind(organizationId, ...scope.values).first<number>('enabled')
  if (enabled === null) throw new Stage0Error('not_found')
  return { enabled: enabled === 1 }
}

/** Revocation keeps the delivery history so the existing event can be canceled. */
export async function setCalendarInvitationConsent(ctx: CommandContext, organizationId: string, enabled: boolean) {
  if (typeof enabled !== 'boolean') throw new Stage0Error('invalid_input')
  const accountId = ctx.principal.accountId
  const scope = calendarConsentScope(ctx, organizationId)
  const email = await ctx.db.prepare(`SELECT a.email FROM accounts a WHERE ${scope.sql}`).bind(...scope.values).first<string>('email')
  if (!email) throw new Stage0Error('not_found')
  await guardedBatch(ctx, `EXISTS(SELECT 1 FROM accounts a WHERE ${scope.sql} AND a.email=?)`, [...scope.values, email], [
    ctx.db.prepare(`INSERT INTO volunteer_calendar_invitation_consents(organization_id,account_id,email,enabled) VALUES (?,?,?,?)
      ON CONFLICT (organization_id,account_id) DO UPDATE SET email=excluded.email,enabled=excluded.enabled`).bind(organizationId, accountId, email, Number(enabled)),
  ])
}
