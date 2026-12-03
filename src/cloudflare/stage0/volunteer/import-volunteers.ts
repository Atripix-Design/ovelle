import type { CommandContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { loadLiveSession } from '../auth/sessions'
import { secretDigest } from '../auth/secrets'
import { foldImportName, parseVolunteerCsv, volunteerImportLimit } from './import-csv'
import { volunteerPersonStatements } from './people'
import { volunteerWritePredicate } from './policy'

type ImportScope = { organizationId: string; programId: string; locationId: string }
type ImportReceipt = { id: string; importedCount: number }

function scopedImport(ctx: CommandContext, b: Bindings, scope: ImportScope): string {
  const locationScope = { kind: 'program_location' as const, programId: scope.programId, locationId: scope.locationId }
  const now = ctx.clock.now()
  // Preview can disclose an existing match as well as prepare a creation.
  return `(${volunteerWritePredicate(b, ctx.principal, scope.organizationId, locationScope, 'people.read', now)})
    AND (${volunteerWritePredicate(b, ctx.principal, scope.organizationId, locationScope, 'people.create', now)})`
}

function nameMatches(b: Bindings, scope: ImportScope, keys: string[]): string {
  return `FROM volunteer_people p JOIN volunteer_people_scopes s
    ON s.organization_id=p.organization_id AND s.person_id=p.id
    WHERE s.organization_id=${b.add(scope.organizationId)}
      AND s.program_id=${b.add(scope.programId)} AND s.location_id=${b.add(scope.locationId)}
      AND lower(trim(p.display_name)) IN (SELECT value FROM json_each(${b.add(JSON.stringify(keys))}))`
}

async function validateImport(ctx: CommandContext, value: unknown, mode: 'preview' | 'commit') {
  const keys = ['organizationId', 'programId', 'locationId', 'csv']
  const input = exactObject(value, mode === 'commit' ? [...keys, 'previewDigest'] : keys, true)
  const { organizationId, programId, locationId, csv, previewDigest } = input
  if (typeof organizationId !== 'string' || typeof programId !== 'string' || typeof locationId !== 'string'
    || ![organizationId, programId, locationId].every(id => !!id.trim() && id.length <= 200 && !/\p{Cc}/u.test(id))
    || typeof csv !== 'string' || new TextEncoder().encode(csv).byteLength > volunteerImportLimit
    || (mode === 'commit' && (typeof previewDigest !== 'string' || !/^[a-f0-9]{64}$/.test(previewDigest)))) {
    throw new Stage0Error('invalid_input')
  }
  const scope = { organizationId, programId, locationId }
  await loadLiveSession(ctx, ctx.principal)
  const authorization = new Bindings()
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${scopedImport(ctx, authorization, scope)}`).bind(...authorization.values).first()) {
    throw new Stage0Error('not_found')
  }
  return { scope, csv, previewDigest }
}

function storedImport(ctx: CommandContext, scope: ImportScope, digest: string) {
  const b = new Bindings()
  const where = `organization_id=${b.add(scope.organizationId)} AND program_id=${b.add(scope.programId)}
    AND location_id=${b.add(scope.locationId)} AND request_digest=${b.add(digest)}`
  return ctx.db.prepare(`SELECT id,row_count AS importedCount FROM volunteer_import_batches
    WHERE ${where} AND (${scopedImport(ctx, b, scope)})`).bind(...b.values).first<ImportReceipt>()
}

async function prepareImport(ctx: CommandContext, value: unknown, mode: 'preview' | 'commit') {
  const { scope, csv, previewDigest: suppliedDigest } = await validateImport(ctx, value, mode)
  const { rows, issues } = parseVolunteerCsv(csv)
  const keys = rows.map(row => foldImportName(row.displayName))
  // Header quoting, newline format, and reordering do not create a new batch.
  const digest = issues.length ? null : await secretDigest(JSON.stringify([
    'volunteer-name-import-v1', scope.organizationId, scope.programId, scope.locationId, [...keys].sort(),
  ]))
  // The confirmation refers to the exact order and names displayed for review.
  const previewDigest = digest ? await secretDigest(JSON.stringify([digest, rows.map(row => row.displayName)])) : null
  return { scope, rows, issues, keys, digest, previewDigest, suppliedDigest }
}

export async function previewVolunteerImport(ctx: CommandContext, value: unknown) {
  const { scope, rows, issues, keys, digest, previewDigest } = await prepareImport(ctx, value, 'preview')
  if (digest) {
    const completed = await storedImport(ctx, scope, digest)
    if (completed) return { rows, issues, previewDigest: null, completed }
  }
  if (rows.length) {
    const b = new Bindings()
    const from = nameMatches(b, scope, keys)
    const existing = await ctx.db.prepare(`SELECT DISTINCT lower(trim(p.display_name)) AS name ${from}
      AND (${scopedImport(ctx, b, scope)})`).bind(...b.values).all<{name: string}>()
    const matches = new Set(existing.results.map(row => row.name))
    for (const row of rows) {
      if (matches.has(foldImportName(row.displayName))) issues.push({ line: row.line, message: 'A volunteer with this name is in the selected directory. Review the existing record before importing.' })
    }
  }
  return { rows, issues: issues.sort((left, right) => left.line - right.line), previewDigest: issues.length ? null : previewDigest, completed: null }
}

export async function commitVolunteerImport(ctx: CommandContext, value: unknown): Promise<ImportReceipt & { replayed: boolean }> {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(ctx.idempotencyKey)) throw new Stage0Error('invalid_input')
  const { scope, rows, issues, keys, digest, previewDigest, suppliedDigest } = await prepareImport(ctx, value, 'commit')
  if (issues.length || !digest || previewDigest !== suppliedDigest) throw new Stage0Error('invalid_input')

  const existing = await storedImport(ctx, scope, digest)
  if (existing) return { ...existing, replayed: true }

  const b = new Bindings()
  const policy = scopedImport(ctx, b, scope)
  const uniqueNames = `NOT EXISTS (SELECT 1 ${nameMatches(b, scope, keys)})`
  const id = ctx.ids.next(), now = ctx.clock.now()
  try {
    await guardedBatch(ctx, `(${policy}) AND ${uniqueNames}`, b.values, [
      ctx.db.prepare(`INSERT INTO volunteer_import_batches
        (id,organization_id,program_id,location_id,request_digest,row_count,actor_account_id,idempotency_key,session_id,request_id,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(id, scope.organizationId, scope.programId, scope.locationId, digest, rows.length,
        ctx.principal.accountId, ctx.idempotencyKey, ctx.principal.sessionId, ctx.requestId, now),
      ...rows.flatMap(row => volunteerPersonStatements(ctx, { ...scope, displayName: row.displayName }, ctx.ids.next())),
    ])
  } catch (error) {
    if ((error instanceof Stage0Error && error.code === 'conflict') || (error instanceof Error && error.message.includes('UNIQUE constraint failed'))) {
      const saved = await storedImport(ctx, scope, digest)
      if (saved) return { ...saved, replayed: true }
      const b = new Bindings()
      if (!await ctx.db.prepare(`SELECT 1 WHERE ${scopedImport(ctx, b, scope)}`).bind(...b.values).first()) throw new Stage0Error('not_found')
      throw new Stage0Error('conflict')
    }
    throw error
  }
  return { id, importedCount: rows.length, replayed: false }
}
