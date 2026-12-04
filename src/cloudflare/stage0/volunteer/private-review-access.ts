import { accessPredicate } from '../access/policy'
import { liveSessionCondition } from '../auth/sessions'
import type { CommandContext } from '../contracts'
import type { Bindings } from '../db'
import { Stage0Error } from '../errors'

const organizationScope = { kind: 'organization' } as const

function activeSession(b: Bindings, ctx: CommandContext) {
  const live = liveSessionCondition(ctx.principal, ctx.clock.now())
  let index = 0
  return live.sql.replace(/\?/g, () => b.add(live.values[index++]))
}

export function staffAccess(b: Bindings, ctx: CommandContext, organization: string) {
  return accessPredicate(b, ctx.principal, organization, 'organization.read', organizationScope, ctx.clock.now())
}

export function passkey(b: Bindings, ctx: CommandContext, recent = false) {
  const now = ctx.clock.now()
  return `EXISTS(SELECT 1 FROM stage0_live_sessions WHERE id=${b.add(ctx.principal.sessionId)}
    AND assurance='passkey' ${recent ? `AND passkey_verified_at>${b.add(now-300_000)} AND passkey_verified_at<=${b.add(now)}` : ''})`
}

export function owner(b: Bindings, ctx: CommandContext, organization: string) {
  return `(${staffAccess(b,ctx,organization)}) AND EXISTS(SELECT 1 FROM organizations
    WHERE id=${b.add(organization)} AND owner_account_id=${b.add(ctx.principal.accountId)})`
}

export function linkedVolunteer(b: Bindings, ctx: CommandContext, organization?: string) {
  const account = b.add(ctx.principal.accountId)
  const session = b.add(ctx.principal.sessionId)
  return `(${activeSession(b,ctx)}) AND EXISTS(
    SELECT 1 FROM volunteer_portal_invitations i
    JOIN organizations org ON org.id=i.organization_id
    JOIN accounts a ON a.id=i.account_id
    JOIN stage0_live_sessions s ON s.id=${session}
    LEFT JOIN identity_connections c ON c.id=s.connection_id
    WHERE i.account_id=${account} AND i.assignment_id IS NOT NULL AND a.email_verified_at IS NOT NULL
    AND (c.organization_id IS NULL OR c.organization_id=org.id)
    AND (org.required_connection_id IS NULL OR (s.method='saml' AND org.required_connection_id=s.connection_id))
    AND i.organization_id=${organization === undefined ? 'listed.id' : b.add(organization)})`
}

export async function requireAccess(ctx: CommandContext, b: Bindings, policy: string) {
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${policy}`).bind(...b.values).first()) throw new Stage0Error('not_found')
}

export function privateText(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) throw new Stage0Error('invalid_input')
  return value.trim()
}

function requireKey(ctx: CommandContext) {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(ctx.idempotencyKey)) throw new Stage0Error('invalid_input')
}

export async function writeWithReplay<Result>(ctx: CommandContext, lookup: () => Promise<Result | null>, write: () => Promise<Result>) {
  requireKey(ctx)
  const prior = await lookup()
  if (prior) return prior
  try { return await write() }
  catch (error) {
    const concurrent = await lookup()
    if (concurrent) return concurrent
    throw error
  }
}
