import type { D1Database } from '@cloudflare/workers-types'
import { Bindings } from '../db'
import { Stage0Error } from '../errors'
import {
  format, recoveryCapturePageBytes, recoveryCapturePageRows, recoveryPdfMaximumBytes, recoveryPdfMinimumBytes, schemas, type OrganizationRecoveryTable,
} from '../domain/organization-recovery-schema.mjs'
import { recoveryCaptureEpochPredicate, type RecoveryCaptureEpoch } from './recovery-capture-epoch'

const pageEnvelopeAllowance = 4096
const maximumSqliteRowId = (1n << 63n) - 1n
const minimumSqliteRowId = -(1n << 63n)
const v2Tables = schemas.get(format)!
const encoder = new TextEncoder()

type ArchiveValue = string | number | null
export interface RecoveryCaptureCursor {
  readonly table: string
  readonly grant: Readonly<RecoveryCaptureEpoch>
  readonly key: readonly string[]
}
interface RecoveryCapturePage {
  rows: ArchiveValue[][]
  next: RecoveryCaptureCursor | null
  encodedBytes: number
}
interface CaptureResult {
  permitted: number
  cursor_valid: number
  candidates: number | null
  recovery_rowid: string | null
  [column: string]: unknown
}

function checkCursor(pin: RecoveryCaptureEpoch, spec: OrganizationRecoveryTable, cursor: RecoveryCaptureCursor): void {
  const scope = cursor.grant
  if (cursor.table !== spec.name || !scope || scope.id !== pin.id || scope.organizationId !== pin.organizationId ||
      scope.ownerAccountId !== pin.ownerAccountId || scope.recipientKeySha256 !== pin.recipientKeySha256 || scope.epoch !== pin.epoch ||
      !Array.isArray(cursor.key) || cursor.key.length !== (spec.order === 'rowid' ? 1 : spec.key.length) ||
      cursor.key.some(value => typeof value !== 'string' || encoder.encode(value).byteLength > 2_000_000)) {
    throw new Stage0Error('invalid_input')
  }
  if (spec.order === 'rowid') {
    const rowId = cursor.key[0]
    if (!/^(0|-?[1-9][0-9]{0,18})$/.test(rowId) || BigInt(rowId) < minimumSqliteRowId || BigInt(rowId) > maximumSqliteRowId) {
      throw new Stage0Error('invalid_input')
    }
  }
}

function keyset(b: Bindings, spec: OrganizationRecoveryTable, cursor: RecoveryCaptureCursor) {
  if (spec.order === 'rowid') {
    const key = b.add(cursor.key[0])
    return { after: `source.rowid>CAST(${key} AS INTEGER)`, at: `source.rowid=CAST(${key} AS INTEGER)` }
  }
  const columns = spec.key.map(column => `source.${column}`)
  const keys = cursor.key.map(value => b.add(value))
  if (columns.length === 1) return { after: `${columns[0]}>${keys[0]}`, at: `${columns[0]}=${keys[0]}` }
  const tuple = `(${columns.join(',')})`
  const position = `(${keys.join(',')})`
  return { after: `${tuple}>${position}`, at: `${tuple}=${position}` }
}

function pageStatement(db: D1Database, pin: RecoveryCaptureEpoch, spec: OrganizationRecoveryTable, cursor: RecoveryCaptureCursor | null) {
  const b = new Bindings()
  const organization = b.add(pin.organizationId)
  const policy = recoveryCaptureEpochPredicate(b, pin, organization)
  const scope = spec.where.replaceAll('$organization', organization)
  const position = cursor && keyset(b, spec, cursor)
  const anchor = position ? `SELECT 1 FROM ${spec.name} source
    WHERE EXISTS(SELECT 1 FROM permitted) AND (${scope}) AND (${position.at}) LIMIT 1` : 'SELECT 1 FROM permitted'
  const keys = spec.order === 'rowid' ? ['rowid'] : spec.key
  const sort = keys.map(column => `source.${column}`)
  const projectedKeys = sort.map((column, index) => `${column} AS order_${index}`)
  const order = keys.map((_, index) => `order_${index}`).join(',')
  const projection = spec.columns.map(column => column === 'content'
    ? `CASE WHEN typeof(source.content)='blob' AND length(source.content)
      BETWEEN ${recoveryPdfMinimumBytes} AND ${recoveryPdfMaximumBytes} THEN hex(source.content) END AS content`
    : `source.${column}`)
  // Bound materialized D1 rows before returning them. Text can expand by six
  // bytes per raw byte in JSON escapes, and PDF hex is larger than archive base64.
  const weight = spec.columns.map(column => column === 'content'
    ? 'coalesce(2*length(CAST(source.content AS BLOB)),0)'
    : `24+6*coalesce(length(CAST(source.${column} AS BLOB)),0)`).join('+')
  const headerColumns = spec.columns.map(column => `NULL AS ${column}`).join(',')
  return db.prepare(`WITH permitted AS MATERIALIZED (SELECT 1 WHERE (${policy})),
    anchored AS MATERIALIZED (${anchor}),
    candidates AS MATERIALIZED (
      SELECT source.rowid AS candidate_rowid,${projectedKeys.join(',')},256+${weight} AS weight
      FROM ${spec.name} source WHERE EXISTS(SELECT 1 FROM anchored) AND (${scope}) AND (${position?.after ?? '1'})
      ORDER BY ${sort.join(',')} LIMIT ${recoveryCapturePageRows}
    ), ranked AS (
      SELECT candidate_rowid,SUM(weight) OVER (ORDER BY ${order} ROWS UNBOUNDED PRECEDING) AS position FROM candidates
    )
    SELECT 0 AS position,EXISTS(SELECT 1 FROM permitted) AS permitted,EXISTS(SELECT 1 FROM anchored) AS cursor_valid,
      (SELECT count(*) FROM candidates) AS candidates,NULL AS recovery_rowid,${headerColumns}
    UNION ALL
    SELECT ranked.position,1,1,NULL,CAST(source.rowid AS TEXT),${projection.join(',')}
    FROM ranked JOIN ${spec.name} source ON source.rowid=ranked.candidate_rowid
    WHERE ranked.position<=${recoveryCapturePageBytes - pageEnvelopeAllowance}
    ORDER BY position`).bind(...b.values)
}

async function encodeDocument(content: unknown, checksum: unknown): Promise<string> {
  if (typeof content !== 'string' || content.length < 2 * recoveryPdfMinimumBytes || content.length > 2 * recoveryPdfMaximumBytes ||
      content.length % 2 !== 0 || !/^[0-9A-F]+$/.test(content) || typeof checksum !== 'string') {
    throw new Error('Missing or invalid recovery document content.')
  }
  const bytes = new Uint8Array(content.length / 2)
  for (let index = 0; index < bytes.length; index++) bytes[index] = parseInt(content.slice(index * 2, index * 2 + 2), 16)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const actual = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  if (actual !== checksum) throw new Error('Recovery document integrity check failed.')
  let binary = ''
  for (let index = 0; index < bytes.length; index += 8192) binary += String.fromCharCode(...bytes.subarray(index, index + 8192))
  return btoa(binary)
}

async function archiveRow(spec: OrganizationRecoveryTable, pin: RecoveryCaptureEpoch, row: CaptureResult): Promise<ArchiveValue[]> {
  if (Object.hasOwn(row, 'organization_id') && row.organization_id !== pin.organizationId) {
    throw new Error('Recovery row points outside the requested organization.')
  }
  const values: ArchiveValue[] = []
  for (const column of spec.columns) {
    const value = column === 'content' ? await encodeDocument(row.content, row.content_sha256) : row[column]
    if (value !== null && typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value))) {
      throw new Error('Recovery row has an invalid value.')
    }
    values.push(value)
  }
  return values
}

/** Continuations belong to the same grant, epoch and scoped table. The SQL
 * independently finds their anchor before opening the next page. */
export async function readRecoveryCapturePage(
  primary: D1Database, pin: RecoveryCaptureEpoch, table: string, cursor: RecoveryCaptureCursor | null,
): Promise<RecoveryCapturePage> {
  const spec = v2Tables.find(candidate => candidate.name === table)
  if (!spec) throw new Stage0Error('invalid_input')
  if (spec.order !== 'rowid' && spec.order !== spec.key.join(',')) throw new Error('Unsupported recovery ordering.')
  if (cursor) checkCursor(pin, spec, cursor)
  const result = await pageStatement(primary, pin, spec, cursor).all<CaptureResult>()
  const [header, ...results] = result.results
  if (header?.permitted !== 1) throw new Stage0Error('conflict')
  if (header.cursor_valid !== 1) throw new Stage0Error('invalid_input')
  if (results.length === 0 && header.candidates !== 0) throw new Error('Recovery row exceeds the capture page limit.')
  const rows: ArchiveValue[][] = []
  let encodedBytes = 2
  for (const row of results) {
    const values = await archiveRow(spec, pin, row)
    encodedBytes += encoder.encode(JSON.stringify(values)).byteLength + Number(rows.length > 0)
    if (encodedBytes > recoveryCapturePageBytes) throw new Error('Recovery page exceeds the capture byte limit.')
    rows.push(values)
  }
  const last = results.at(-1)
  if (!last) return { rows, next: null, encodedBytes }
  const key = (spec.order === 'rowid' ? [last.recovery_rowid] : spec.key.map(column => last[column]))
  if (key.some(value => typeof value !== 'string')) throw new Error('Recovery row lacks its continuation key.')
  const next: RecoveryCaptureCursor = { table, grant: { ...pin }, key: key as string[] }
  return { rows, next, encodedBytes }
}

/** An empty page is guarded too. Reconfirm after consuming every table and
 * before publishing an artifact. Do not reuse results after a changed pin. */
export async function requireCurrentRecoveryCapture(primary: D1Database, pin: RecoveryCaptureEpoch): Promise<void> {
  const b = new Bindings()
  const organization = b.add(pin.organizationId)
  const policy = recoveryCaptureEpochPredicate(b, pin, organization)
  if (await primary.prepare(`SELECT 1 AS allowed WHERE (${policy})`).bind(...b.values).first<number>('allowed') !== 1) {
    throw new Stage0Error('conflict')
  }
}
