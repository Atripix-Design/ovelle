import { accessPredicate } from '../access/policy'
import type { Principal, RequestContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { identifier } from '../staff/validation'

type BackupOwnerContext = RequestContext & { principal: Principal }

export interface BackupScheduleAuthorization {
  id: string
  organizationId: string
  recipientKeySha256: string
}

function ownerPolicy(b: Bindings, ctx: BackupOwnerContext, organizationId: string): string {
  const now = ctx.clock.now()
  const owner = accessPredicate(b, ctx.principal, organizationId, 'backup.schedule', { kind: 'organization' }, now)
  return `(${owner}) AND EXISTS(SELECT 1 FROM stage0_live_sessions WHERE id=${b.add(ctx.principal.sessionId)}
    AND passkey_credential_id IS NOT NULL AND passkey_verified_at>${b.add(now - 300_000)})`
}

async function recipientFingerprint(publicKey: ArrayBuffer): Promise<string> {
  if (!(publicKey instanceof ArrayBuffer) || publicKey.byteLength > 1024) throw new Stage0Error('invalid_input')
  const encoded = publicKey.slice(0)
  const key = await crypto.subtle.importKey('spki', encoded, { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['encrypt'])
    .catch(() => { throw new Stage0Error('invalid_input') })
  if (!('modulusLength' in key.algorithm) || key.algorithm.modulusLength !== 3072) throw new Stage0Error('invalid_input')
  const spki = await crypto.subtle.exportKey('spki', key)
  if (!(spki instanceof ArrayBuffer)) throw new Error('Expected a binary recovery public key.')
  const hash = await crypto.subtle.digest('SHA-256', spki)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Embed in the scoped capture SELECTs inside the same D1 batch. The grant ID
 * fences old work even when the owner later authorizes the same public key.
 * The caller supplies a fixed repository SQL column or expression for the row's organization. */
export function backupScheduleCapturePredicate(
  b: Bindings, grant: BackupScheduleAuthorization, rowOrganizationSql: string,
): string {
  return `EXISTS(SELECT 1 FROM backup_schedule_authorizations grant_row
    JOIN organizations org ON org.id=grant_row.organization_id AND org.owner_account_id=grant_row.owner_account_id
    JOIN accounts owner ON owner.id=org.owner_account_id AND owner.disabled_at IS NULL
    JOIN organization_memberships member ON member.organization_id=org.id AND member.account_id=owner.id
      AND member.state='active' AND member.preset='admin'
    WHERE grant_row.organization_id=(${rowOrganizationSql}) AND grant_row.state='active' AND grant_row.id=${b.add(grant.id)}
      AND grant_row.organization_id=${b.add(grant.organizationId)} AND grant_row.recipient_key_sha256=${b.add(grant.recipientKeySha256)})`
}

export async function readBackupScheduleAuthorization(ctx: BackupOwnerContext, organization: string): Promise<BackupScheduleAuthorization | null> {
  const organizationId = identifier(organization)
  const b = new Bindings()
  const org = b.add(organizationId)
  const policy = ownerPolicy(b, ctx, organizationId)
  const row = await ctx.db.prepare(`SELECT g.id,g.recipient_key_sha256 AS recipientKeySha256
    FROM organizations o LEFT JOIN backup_schedule_authorizations g ON g.organization_id=o.id AND g.state='active'
    WHERE o.id=${org} AND (${policy})`).bind(...b.values).first<{id: string | null; recipientKeySha256: string | null}>()
  if (!row) throw new Stage0Error('forbidden')
  return row.id && row.recipientKeySha256 ? { id: row.id, organizationId, recipientKeySha256: row.recipientKeySha256 } : null
}

export async function authorizeBackupSchedule(ctx: BackupOwnerContext, input: {
  organizationId: string
  recipientPublicKey: ArrayBuffer
  expectedAuthorizationId: string | null
}): Promise<BackupScheduleAuthorization> {
  const organizationId = identifier(input.organizationId)
  const expected = input.expectedAuthorizationId === null ? null : identifier(input.expectedAuthorizationId)
  const recipientKeySha256 = await recipientFingerprint(input.recipientPublicKey)
  const id = ctx.ids.next()
  const now = ctx.clock.now()
  const b = new Bindings()
  const policy = ownerPolicy(b, ctx, organizationId)
  const active = `(SELECT id FROM backup_schedule_authorizations WHERE organization_id=${b.add(organizationId)} AND state='active')`
  await guardedBatch(ctx, `(${policy}) AND ${active} IS ${b.add(expected)}`, b.values, [
    ctx.db.prepare("UPDATE backup_schedule_authorizations SET state='rotated',finished_session_id=?,finished_at=? WHERE organization_id=? AND id=? AND state='active'")
      .bind(ctx.principal.sessionId, now, organizationId, expected),
    ctx.db.prepare(`INSERT INTO backup_schedule_authorizations
      (id,organization_id,owner_account_id,issued_session_id,issued_at,recipient_key_sha256) VALUES(?,?,?,?,?,?)`)
      .bind(id, organizationId, ctx.principal.accountId, ctx.principal.sessionId, now, recipientKeySha256),
  ])
  return { id, organizationId, recipientKeySha256 }
}

export async function revokeBackupSchedule(ctx: BackupOwnerContext, organization: string, authorization: string): Promise<void> {
  const organizationId = identifier(organization)
  const id = identifier(authorization)
  const b = new Bindings()
  const policy = ownerPolicy(b, ctx, organizationId)
  const active = `EXISTS(SELECT 1 FROM backup_schedule_authorizations
    WHERE organization_id=${b.add(organizationId)} AND id=${b.add(id)} AND state='active')`
  await guardedBatch(ctx, `(${policy}) AND (${active})`, b.values, [
    ctx.db.prepare("UPDATE backup_schedule_authorizations SET state='revoked',finished_session_id=?,finished_at=? WHERE organization_id=? AND id=? AND state='active'")
      .bind(ctx.principal.sessionId, ctx.clock.now(), organizationId, id),
  ])
}
