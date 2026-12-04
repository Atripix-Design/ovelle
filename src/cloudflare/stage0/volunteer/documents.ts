import type { CommandContext, Principal, RequestContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { loadLiveSession } from '../auth/sessions'
import { volunteerWritePredicate } from './policy'

const maxFileBytes = 256 * 1024
export const documentUploadBodyLimit = 352_000

export type VolunteerDocumentScope = {
  organizationId: string
  personId: string
  programId: string
  locationId: string
}

type Version = {
  id: string
  documentId: string
  number: number
  title: string
  sha256: string
  size: number
  uploadedAt: number
  acknowledgementCount: number
  acknowledgedAt: number | null
}

function scopedWhere(b: Bindings, scope: VolunteerDocumentScope, alias: 's' | 'v') {
  return [
    ['organization_id', scope.organizationId], ['person_id', scope.personId],
    ['program_id', scope.programId], ['location_id', scope.locationId],
  ].map(([column, value]) => `${alias}.${column}=${b.add(value)}`).join(' AND ')
}

/** Document access is separate from directory access. Only the current owner
 * with a live passkey-assured session may act within the registered scope.
 */
function documentAccess(b: Bindings, ctx: RequestContext, principal: Principal, scope: VolunteerDocumentScope) {
  const owner = b.add(principal.accountId)
  const org = b.add(scope.organizationId)
  const registered = scopedWhere(b, scope, 's')
  const policy = volunteerWritePredicate(b, principal, scope.organizationId, { kind: 'program_location', ...scope }, 'people.read', ctx.clock.now())
  return `(${policy}) AND EXISTS(SELECT 1 FROM organizations WHERE id=${org} AND owner_account_id=${owner})
    AND EXISTS(SELECT 1 FROM volunteer_people_scopes s WHERE ${registered})`
}

async function requireDocumentAccess(ctx: RequestContext, principal: Principal, scope: VolunteerDocumentScope) {
  if (!Object.values(scope).every(value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/\p{Cc}/u.test(value))) {
    throw new Stage0Error('invalid_input')
  }
  await loadLiveSession(ctx, principal)
  const b = new Bindings()
  const policy = documentAccess(b, ctx, principal, scope)
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${policy}`).bind(...b.values).first()) throw new Stage0Error('not_found')
}

export async function listDocumentVersions(ctx: RequestContext, principal: Principal, scope: VolunteerDocumentScope) {
  await requireDocumentAccess(ctx, principal, scope)
  const b = new Bindings()
  const where = scopedWhere(b, scope, 'v')
  const policy = documentAccess(b, ctx, principal, scope)
  const actor = b.add(principal.accountId)
  const { results } = await ctx.db.prepare(`SELECT v.id, v.document_id AS documentId, v.version_number AS number, v.title,
    v.content_sha256 AS sha256, length(v.content) AS size, v.created_at AS uploadedAt,
    (SELECT count(*) FROM volunteer_document_acknowledgements a WHERE a.version_id=v.id) AS acknowledgementCount,
    (SELECT created_at FROM volunteer_document_acknowledgements a WHERE a.version_id=v.id AND a.actor_account_id=${actor}) AS acknowledgedAt
    FROM volunteer_document_versions v WHERE ${where} AND ${policy}
    ORDER BY v.document_id, v.version_number DESC LIMIT 50`).bind(...b.values).all<Version>()
  return { versions: results }
}

function encodeBase64(bytes: Uint8Array) {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192))
  }
  return btoa(binary)
}

function pdfBytes(value: unknown) {
  if (typeof value !== 'string' || value.length > 4 * Math.ceil(maxFileBytes / 3)) throw new Stage0Error('invalid_input')
  let binary: string
  try { binary = atob(value) } catch { throw new Stage0Error('invalid_input') }
  if (binary.length > maxFileBytes || binary.length < 12 ||
    !/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(binary) || !/%%EOF\s*$/.test(binary.slice(-1024)) || btoa(binary) !== value) {
    throw new Stage0Error('invalid_input')
  }
  return Uint8Array.from(binary, char => char.charCodeAt(0))
}

export async function downloadDocumentVersion(ctx: RequestContext, principal: Principal, scope: VolunteerDocumentScope, version: string) {
  await requireDocumentAccess(ctx, principal, scope)
  const b = new Bindings()
  const where = scopedWhere(b, scope, 'v')
  const id = b.add(version)
  const policy = documentAccess(b, ctx, principal, scope)
  // Read a stable SQLite representation across D1 and the guest adapter.
  const result = await ctx.db.prepare(`SELECT hex(content) AS content FROM volunteer_document_versions v
    WHERE ${where} AND v.id=${id} AND ${policy}`).bind(...b.values).first<{ content: string }>()
  if (!result) throw new Stage0Error('not_found')
  const bytes = new Uint8Array(result.content.length / 2)
  for (let index = 0; index < bytes.length; index++) bytes[index] = parseInt(result.content.slice(index * 2, index * 2 + 2), 16)
  return { data: encodeBase64(bytes) }
}

export async function uploadDocumentVersion(ctx: CommandContext, scope: VolunteerDocumentScope, inputs: Record<string, unknown>) {
  await requireDocumentAccess(ctx, ctx.principal, scope)
  const { title, data, replaces } = inputs
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 100 || /\p{Cc}/u.test(title) ||
    (replaces !== null && (typeof replaces !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(replaces))) ||
    !/^[A-Za-z0-9_-]{16,128}$/.test(ctx.idempotencyKey)) throw new Stage0Error('invalid_input')
  const bytes = pdfBytes(data)
  const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  const name = title.trim()
  const prior = async () => {
    const b = new Bindings()
    const policy = documentAccess(b, ctx, ctx.principal, scope)
    const receipt = await ctx.db.prepare(`SELECT id, document_id, version_number, person_id, program_id, location_id, title, content_sha256
      FROM volunteer_document_versions WHERE organization_id=${b.add(scope.organizationId)}
      AND actor_account_id=${b.add(ctx.principal.accountId)} AND idempotency_key=${b.add(ctx.idempotencyKey)} AND ${policy}`)
      .bind(...b.values)
      .first<{ id: string; document_id: string; version_number: number; person_id: string; program_id: string; location_id: string; title: string; content_sha256: string }>()
    if (!receipt) return null
    if (receipt.person_id !== scope.personId || receipt.program_id !== scope.programId || receipt.location_id !== scope.locationId ||
      receipt.title !== name || receipt.content_sha256 !== fingerprint ||
      (receipt.version_number === 1 ? replaces !== null : receipt.document_id !== replaces)) throw new Stage0Error('conflict')
    return { id: receipt.id }
  }
  const replay = await prior()
  if (replay) return replay

  const b = new Bindings()
  const policy = documentAccess(b, ctx, ctx.principal, scope)
  const where = scopedWhere(b, scope, 'v')
  let documentId = ctx.ids.next()
  let version = 1
  let capacity = `(SELECT count(*) FROM volunteer_document_versions v WHERE ${where} AND v.version_number=1) < 5`
  if (replaces !== null) {
    const previous = await ctx.db.prepare(`SELECT max(version_number) AS number, min(title) AS title
      FROM volunteer_document_versions WHERE organization_id=? AND person_id=? AND program_id=? AND location_id=? AND document_id=?`)
      .bind(scope.organizationId, scope.personId, scope.programId, scope.locationId, replaces)
      .first<{ number: number | null; title: string | null }>()
    if (!previous?.number) throw new Stage0Error('not_found')
    if (previous.title !== name || previous.number >= 10) throw new Stage0Error('conflict')
    documentId = replaces
    version = previous.number + 1
    capacity = `(SELECT max(version_number) FROM volunteer_document_versions v WHERE ${where}
      AND v.document_id=${b.add(documentId)}) = ${b.add(previous.number)}`
  }
  const id = version === 1 ? documentId : ctx.ids.next()
  try {
    await guardedBatch(ctx, `(${policy}) AND (${capacity})`, b.values, [
      ctx.db.prepare(`INSERT INTO volunteer_document_versions
        (id, organization_id, person_id, program_id, location_id, document_id, version_number, title, content,
        content_sha256, actor_account_id, session_id, request_id, idempotency_key, created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(id, scope.organizationId, scope.personId, scope.programId, scope.locationId, documentId, version, name,
          bytes, fingerprint, ctx.principal.accountId, ctx.principal.sessionId, ctx.requestId, ctx.idempotencyKey, ctx.clock.now()),
    ])
  } catch (error) {
    if (error instanceof Stage0Error || (error instanceof Error && error.message.includes('UNIQUE constraint failed'))) {
      const saved = await prior()
      if (saved) return saved
      throw new Stage0Error('conflict')
    }
    throw error
  }
  return { id }
}

export async function acknowledgeDocumentVersion(ctx: CommandContext, scope: VolunteerDocumentScope, version: string) {
  await requireDocumentAccess(ctx, ctx.principal, scope)
  const b = new Bindings()
  const where = scopedWhere(b, scope, 'v')
  const id = b.add(version)
  const policy = documentAccess(b, ctx, ctx.principal, scope)
  const visible = `(${policy}) AND EXISTS(SELECT 1 FROM volunteer_document_versions v WHERE ${where} AND v.id=${id})`
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${visible}`).bind(...b.values).first()) throw new Stage0Error('not_found')
  await guardedBatch(ctx, visible, b.values, [
    ctx.db.prepare(`INSERT INTO volunteer_document_acknowledgements
      (version_id, actor_account_id, session_id, request_id, created_at) VALUES(?,?,?,?,?)
      ON CONFLICT (version_id, actor_account_id) DO NOTHING`)
      .bind(version, ctx.principal.accountId, ctx.principal.sessionId, ctx.requestId, ctx.clock.now()),
  ])
  return { id: version }
}
