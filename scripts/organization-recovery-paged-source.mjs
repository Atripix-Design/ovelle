import {
  format, maximumRecoveryArchiveBytes, maximumRecoveryRowsPerTable, recoveryCapturePageBytes, recoveryCapturePageRows, schemas,
} from '../src/cloudflare/stage0/domain/organization-recovery-schema.mjs'

const tables = schemas.get(format)
const maximumSqliteRowId = (1n << 63n) - 1n
const minimumSqliteRowId = -(1n << 63n)

function sourcePin(pin, scope) {
  if (!pin || typeof pin.id !== 'string' || !pin.id || pin.id.length > 256 ||
      !Number.isSafeInteger(pin.epoch) || pin.epoch < 0 ||
      pin.organizationId !== scope.organizationId || pin.ownerAccountId !== scope.ownerAccountId ||
      pin.recipientKeySha256 !== scope.recipientKeySha256) {
    throw new Error('Recovery source did not confirm the expected organization, owner and enrolled public key.')
  }
  return Object.freeze({
    id: pin.id, epoch: pin.epoch, organizationId: pin.organizationId, ownerAccountId: pin.ownerAccountId,
    recipientKeySha256: pin.recipientKeySha256,
  })
}

function cursorMatches(pin, spec, cursor) {
  return cursor?.table === spec.name && cursor.grant &&
    Object.keys(pin).every(attribute => cursor.grant[attribute] === pin[attribute]) &&
    Array.isArray(cursor.key) && cursor.key.length === (spec.order === 'rowid' ? 1 : spec.key.length) &&
    cursor.key.every(value => typeof value === 'string' && Buffer.byteLength(value) <= 2_000_000)
}

function orderedKey(spec, previous, next, lastRow) {
  if (spec.order === 'rowid') {
    const raw = next[0]
    if (!/^(0|-?[1-9][0-9]{0,18})$/.test(raw)) return false
    const key = BigInt(raw)
    return key >= minimumSqliteRowId && key <= maximumSqliteRowId && (!previous || key > BigInt(previous[0]))
  }
  if (spec.key.some((column, index) => next[index] !== lastRow[spec.columns.indexOf(column)])) return false
  if (!previous) return true
  // SQLite orders declared TEXT keys by UTF-8 bytes within the V2 selectors.
  const differing = next.findIndex((key, index) => key !== previous[index])
  return differing !== -1 && Buffer.compare(Buffer.from(next[differing]), Buffer.from(previous[differing])) > 0
}

// Count JSON's UTF-8 size before assembly so even a false page receipt cannot
// cause a large string allocation. Well-formed JSON escapes lone surrogates.
function jsonStringBytes(value, remaining) {
  let bytes = 2
  for (let index = 0; index < value.length && bytes <= remaining; index++) {
    const code = value.charCodeAt(index)
    if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) bytes += 2
    else if (code < 32) bytes += 6
    else if (code < 128) bytes++
    else if (code < 2048) bytes += 2
    else if (code < 55296 || code > 57343) bytes += 3
    else if (code <= 56319 && value.charCodeAt(index + 1) >= 56320 && value.charCodeAt(index + 1) <= 57343) {
      bytes += 4
      index++
    } else bytes += 6
  }
  return bytes
}

function measurePage(spec, page) {
  if (!page || !Array.isArray(page.rows) || page.rows.length > recoveryCapturePageRows ||
      !Number.isSafeInteger(page.encodedBytes) || page.encodedBytes < 2 || page.encodedBytes > recoveryCapturePageBytes) {
    throw new Error('Recovery source returned an invalid or oversized page.')
  }
  let bytes = 2 + Math.max(0, page.rows.length - 1)
  for (const row of page.rows) {
    if (!Array.isArray(row) || row.length !== spec.columns.length) throw new Error('Recovery source returned an invalid row.')
    bytes += 2 + row.length - 1
    for (const value of row) {
      if (value === null) bytes += 4
      else if (typeof value === 'string') bytes += jsonStringBytes(value, recoveryCapturePageBytes - bytes)
      else if (typeof value === 'number' && Number.isSafeInteger(value)) bytes += String(value).length
      else throw new Error('Recovery source returned an invalid row.')
      if (bytes > recoveryCapturePageBytes) throw new Error('Recovery source returned an oversized page.')
    }
  }
  if (bytes !== page.encodedBytes) throw new Error('Recovery source page bytes do not match the receipt.')
  return bytes
}

/** Open and consume a trusted internal source. The source must implement live
 * primary-DB checks for open, page (including the empty end), and requireCurrent. */
export async function assemblePagedRecovery(source, scope) {
  if (!source || !['open', 'readPage', 'requireCurrent'].every(method => typeof source[method] === 'function')) {
    throw new Error('A trusted paged recovery source with a final live check is required.')
  }
  const pin = sourcePin(await source.open(Object.freeze({ ...scope })), scope)
  const records = Object.fromEntries(tables.map(spec => [spec.name, []]))
  const data = {
    format, organizationId: pin.organizationId, ownerAccountId: pin.ownerAccountId,
    createdAt: new Date().toISOString(), records,
  }
  let bytes = Buffer.byteLength(JSON.stringify({ data, sha256: '0'.repeat(64) }))
  for (const spec of tables) {
    const tableRows = records[spec.name]
    let cursor = null
    // Non-empty pages consume at least one of the V2 table's allowed rows;
    // the only remaining iteration is its live-guarded empty end.
    for (let pageNumber = 0; pageNumber <= maximumRecoveryRowsPerTable; pageNumber++) {
      const page = await source.readPage(pin, spec.name, cursor)
      const pageBytes = measurePage(spec, page)
      if (!page.rows.length) {
        if (page.next !== null) throw new Error('An empty recovery page cannot advance the cursor.')
        break
      }
      if (tableRows.length + page.rows.length > maximumRecoveryRowsPerTable ||
          pageNumber === maximumRecoveryRowsPerTable) {
        throw new Error('Recovery source exceeds its per-table row limit.')
      }
      const next = page.next
      if (!cursorMatches(pin, spec, next) || !orderedKey(spec, cursor?.key, next.key, page.rows.at(-1))) {
        throw new Error('Recovery source returned an invalid or non-advancing cursor.')
      }
      bytes += pageBytes - 2 + Number(tableRows.length > 0)
      if (bytes > maximumRecoveryArchiveBytes) throw new Error('Recovery snapshot exceeds 64 MiB.')
      tableRows.push(...page.rows.map(row => row.slice()))
      cursor = Object.freeze({ table: spec.name, grant: pin, key: Object.freeze([...next.key]) })
    }
  }
  return {
    data,
    async requireCurrent() {
      if (await source.requireCurrent(pin) !== undefined) throw new Error('Recovery source did not confirm a current pin.')
    },
  }
}
