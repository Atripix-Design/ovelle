import { createHash } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync,
  readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { backup, DatabaseSync } from 'node:sqlite'
import { backupOverhead, openOrganizationBackup, sealOrganizationBackup } from './organization-backup-envelope.mjs'

const format = 'ovelle-organization-recovery-v1'
const maximumBytes = 64 * 1024 * 1024
const maximumRows = 100_000
const table = (name, key, columns, where = 'organization_id=?') => ({
  name, key, columns: [...key, ...columns], where,
})

// Explicitly select operational fields. Identity tables, sessions, invitations,
// outboxes, recurring payments and provider credentials never enter the portable file.
const tables = [
  table('programs', ['id'], ['organization_id', 'name', 'version', 'archived_at']),
  table('locations', ['id'], ['organization_id', 'name', 'version', 'archived_at']),
  table('volunteer_people', ['organization_id', 'id'], ['display_name', 'created_at']),
  table('volunteer_people_scopes', ['organization_id', 'person_id', 'program_id', 'location_id'], []),
  table('volunteer_occurrences', ['organization_id', 'id'],
    ['program_id', 'location_id', 'title', 'starts_at', 'ends_at', 'capacity', 'status']),
  table('volunteer_role_requirements', ['organization_id', 'occurrence_id', 'role_id'], ['name', 'capacity']),
  table('volunteer_document_versions', ['id'], ['organization_id', 'person_id', 'program_id', 'location_id', 'document_id',
    'version_number', 'title', 'content', 'content_sha256', 'actor_account_id', 'session_id', 'request_id', 'idempotency_key', 'created_at']),
  table('volunteer_document_acknowledgements', ['version_id', 'actor_account_id'], ['session_id', 'request_id', 'created_at'],
    'version_id IN (SELECT id FROM volunteer_document_versions WHERE organization_id=?)'),
]
const tableNames = tables.map(({ name }) => name)

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const digest = data => sha256(JSON.stringify(data))

function privateDirectory(input) {
  const directory = realpathSync(resolve(input))
  const info = lstatSync(directory)
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    throw new Error('Recovery directory must be owned by the operator and private (mode 0700).')
  }
  return directory
}

function member(directory, filename) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(filename ?? '')) throw new Error('Use a filename within the recovery directory.')
  return join(directory, filename)
}

function privateFile(info) {
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    throw new Error('Recovery files must be private, regular files owned by the operator (mode 0600).')
  }
}

function archiveBytes(archive) {
  const bytes = Buffer.from(JSON.stringify(archive))
  if (bytes.length > maximumBytes) throw new Error('Recovery snapshot exceeds 64 MiB.')
  return bytes
}

function writePrivateFile(path, bytes) {
  const output = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try {
    writeFileSync(output, bytes)
    fsyncSync(output)
  } catch (error) {
    rmSync(path)
    throw error
  } finally {
    closeSync(output)
  }
}

function readPrivateFile(path, maximum) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(file)
    privateFile(info)
    if (info.size > maximum) throw new Error('Recovery file exceeds its allowed size.')
    const bytes = readFileSync(file)
    if (bytes.length > maximum) throw new Error('Recovery file exceeds its allowed size.')
    return bytes
  } finally {
    closeSync(file)
  }
}

function parseSnapshot(bytes, organizationId, ownerAccountId) {
  const { data, sha256: checksum } = JSON.parse(bytes.toString('utf8'))
  if (checksum !== digest(data)) throw new Error('Recovery snapshot integrity check failed.')
  if (data.format !== format || data.organizationId !== organizationId || data.ownerAccountId !== ownerAccountId) {
    throw new Error('Recovery snapshot organization, owner or format mismatch.')
  }
  if (Object.keys(data.records).join(',') !== tableNames.join(',')) throw new Error('Unexpected recovery table list.')
  for (const spec of tables) {
    const seen = new Set()
    const records = data.records[spec.name]
    if (!Array.isArray(records) || records.length > maximumRows) throw new Error('Invalid recovery row list.')
    for (const values of records) {
      if (!Array.isArray(values) || values.length !== spec.columns.length) throw new Error('Invalid recovery row shape.')
      const row = unpack(spec, values, organizationId)
      const key = JSON.stringify(spec.key.map(column => row[column]))
      if (seen.has(key)) throw new Error('Duplicate recovery row key.')
      seen.add(key)
    }
  }
  validateDocumentLineage(data.records, organizationId)
  return { data, sha256: checksum }
}

function archiveSummary({ data, sha256 }) {
  return { sha256, rows: Object.fromEntries(tables.map(({ name }) => [name, data.records[name].length])) }
}

function requireOwner(database, organizationId, ownerAccountId) {
  if (!database.prepare(`SELECT 1 FROM organizations o JOIN accounts a ON a.id=o.owner_account_id
    JOIN organization_memberships m ON m.organization_id=o.id AND m.account_id=a.id
    WHERE o.id=? AND a.id=? AND a.disabled_at IS NULL AND m.state='active' AND m.preset='admin'`)
    .get(organizationId, ownerAccountId)) {
    throw new Error('The requested organization and active owner do not match this database.')
  }
}

function snapshot(database, organizationId, ownerAccountId) {
  requireOwner(database, organizationId, ownerAccountId)
  const records = {}
  let bytes = 0
  for (const { name, columns, key, where } of tables) {
    const results = database.prepare(
      `SELECT ${columns.join(',')} FROM ${name} WHERE ${where} ORDER BY ${key.join(',')} LIMIT ${maximumRows + 1}`,
    ).iterate(organizationId)
    records[name] = []
    for (const row of results) {
      const values = columns.map(column => column === 'content' ? Buffer.from(row[column]).toString('base64') : row[column])
      unpack({ columns }, values, organizationId)
      bytes += Buffer.byteLength(JSON.stringify(values)) + 1
      if (bytes > maximumBytes || records[name].length >= maximumRows) throw new Error('Recovery snapshot exceeds scope limits.')
      records[name].push(values)
    }
  }
  validateDocumentLineage(records, organizationId)
  const data = { format, organizationId, ownerAccountId, createdAt: new Date().toISOString(), records }
  return { data, sha256: digest(data) }
}

function unpack({ columns }, values, organizationId) {
  const row = Object.fromEntries(columns.map((column, index) => [column, values[index]]))
  if (Object.hasOwn(row, 'organization_id') && row.organization_id !== organizationId) {
    throw new Error('Recovery row points outside the requested organization.')
  }
  if (values.some(value => value !== null && typeof value !== 'string' && !Number.isSafeInteger(value))) {
    throw new Error('Recovery row has an invalid value.')
  }
  if (Object.hasOwn(row, 'content')) {
    if (typeof row.content !== 'string' || row.content.length > 349_528) throw new Error('Invalid recovery document content.')
    const bytes = Buffer.from(row.content, 'base64')
    if (bytes.length < 12 || bytes.length > 262_144 || bytes.toString('base64') !== row.content || sha256(bytes) !== row.content_sha256) {
      throw new Error('Recovery document integrity check failed.')
    }
    row.content = bytes
  }
  return row
}

function validateDocumentLineage(records, organizationId) {
  const spec = tables.find(({ name }) => name === 'volunteer_document_versions')
  const versions = records[spec.name].map(values => unpack(spec, values, organizationId))
  const ids = new Set(versions.map(({ id }) => id))
  const roots = new Map(versions.filter(({ id, document_id, version_number }) =>
    id === document_id && version_number === 1).map(row => [row.id, row]))
  for (const version of versions) {
    const root = roots.get(version.document_id)
    if (!root || ['person_id', 'program_id', 'location_id'].some(column => root[column] !== version[column])) {
      throw new Error('Recovery document version points outside its document scope.')
    }
  }
  if (records.volunteer_document_acknowledgements.some(([version]) => !ids.has(version))) {
    throw new Error('Recovery acknowledgement points outside the snapshot.')
  }
}

function restoreOrder(spec, rows) {
  if (spec.name !== 'volunteer_document_versions') return rows
  // Version one is the root document row and must exist before its later versions.
  return rows.sort((a, b) => a.version_number - b.version_number)
}

function plan(database, archived, targetIdentity) {
  const { organizationId, ownerAccountId } = archived.data
  const current = snapshot(database, organizationId, ownerAccountId)
  const counts = {}
  const missing = {}
  for (const spec of tables) {
    const existing = new Map(current.data.records[spec.name].map(values => {
      const row = unpack(spec, values, organizationId)
      return [JSON.stringify(spec.key.map(column => row[column])), JSON.stringify(values)]
    }))
    const tally = { insert: 0, identical: 0, conflict: 0 }
    const additions = []
    for (const values of archived.data.records[spec.name]) {
      const row = unpack(spec, values, organizationId)
      const currentValue = existing.get(JSON.stringify(spec.key.map(column => row[column])))
      if (currentValue === undefined) {
        tally.insert++
        additions.push(row)
      } else if (currentValue === JSON.stringify(values)) {
        tally.identical++
      } else {
        tally.conflict++
      }
    }
    counts[spec.name] = tally
    missing[spec.name] = restoreOrder(spec, additions)
  }
  const schema = database.prepare(`SELECT type,name,sql FROM sqlite_master
    WHERE sql IS NOT NULL ORDER BY type,name`).all()
  const planSha256 = digest([targetIdentity, schema, archived.sha256, current.data.records, counts])
  return { counts, missing, planSha256 }
}

function insertPlannedRows(database, missing) {
  const before = database.prepare('SELECT total_changes() AS count').get().count
  let inserts = 0
  for (const { name, columns } of tables) {
    const insert = database.prepare(`INSERT INTO ${name} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
    for (const row of missing[name]) {
      if (insert.run(...columns.map(column => row[column])).changes !== 1) throw new Error('A recovery row was not inserted.')
      inserts++
    }
  }
  if (database.prepare('SELECT total_changes() AS count').get().count - before !== inserts) {
    throw new Error('Recovery caused an unexpected trigger side effect.')
  }
  if (database.prepare('PRAGMA foreign_key_check').iterate().next().value) {
    throw new Error('Recovered database has an unresolved relationship.')
  }
  return inserts
}

function privateDatabase(path, readOnly) {
  privateFile(lstatSync(path))
  return new DatabaseSync(path, { readOnly, enableForeignKeyConstraints: true })
}

async function withClone(directory, target, output, operation) {
  const temp = mkdtempSync(join(directory, '.ovelle-recovery-'))
  const cloned = join(temp, 'private.sqlite')
  try {
    const sourceIdentity = lstatSync(target)
    const source = privateDatabase(target, true)
    try {
      closeSync(openSync(cloned, 'wx', 0o600))
      await backup(source, cloned)
    } finally {
      source.close()
    }
    const currentIdentity = lstatSync(target)
    if (currentIdentity.dev !== sourceIdentity.dev || currentIdentity.ino !== sourceIdentity.ino) {
      throw new Error('The source database changed during cloning.')
    }
    const clone = privateDatabase(cloned, false)
    let result
    try {
      result = operation(clone, [target, sourceIdentity.dev, sourceIdentity.ino])
    } finally {
      clone.close()
    }
    if (output && result.restored) {
      // link is atomic and refuses to overwrite an existing database or symlink.
      linkSync(cloned, output)
    }
    return result
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

function createArchive(path, organizationId, ownerAccountId) {
  const db = privateDatabase(path, true)
  try {
    db.exec('BEGIN')
    return snapshot(db, organizationId, ownerAccountId)
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK')
    db.close()
  }
}

function readKey(directory, filename) {
  return readPrivateFile(member(directory, filename), 8 * 1024)
}

/** Seal in memory so an unattended upload never writes a plaintext archive. */
export function sealRecoveryArchive(workDir, { databaseFile, organizationId, ownerAccountId, publicKeyFile, keySha256 }) {
  const directory = privateDirectory(workDir)
  const sourcePath = member(directory, databaseFile)
  const publicKey = readKey(directory, publicKeyFile)
  if (keySha256 !== undefined) {
    if (sha256(publicKey) !== keySha256) throw new Error('Public recovery key does not match the pinned file digest.')
    // Scheduled snapshots must be detached. No accompanying SQLite file can
    // silently provide a different view than the dated input file.
    if (['-wal', '-shm', '-journal'].some(suffix => lstatSync(sourcePath + suffix, { throwIfNoEntry: false }))) {
      throw new Error('Scheduled backup requires a detached source without SQLite sidecars.')
    }
  }
  const archived = createArchive(sourcePath, organizationId, ownerAccountId)
  const bytes = archiveBytes(archived)
  try {
    const sealed = sealOrganizationBackup(bytes, publicKey)
    const receipt = { ...archiveSummary(archived), encryptedSha256: sha256(sealed), encryptedBytes: sealed.length }
    // Retries compare the selected records independently of the actual
    // capture timestamp and randomized envelope encryption.
    const snapshotSha256 = keySha256 === undefined ? undefined :
      digest([archived.data.format, organizationId, ownerAccountId, archived.data.records])
    return { sealed, receipt, snapshotSha256 }
  } finally {
    bytes.fill(0)
  }
}

async function runRecoveryCommand([action, workDir, databaseFile, organizationId, ownerAccountId, snapshotFile, ...extra]) {
  if (!['export', 'preview', 'restore', 'backup', 'unlock-backup'].includes(action) || ![organizationId, ownerAccountId].every(id =>
    typeof id === 'string' && id.length > 0 && id.length <= 256 && !/\p{Cc}/u.test(id))) {
    throw new Error('Run --help for supported recovery commands and required arguments.')
  }
  const directory = privateDirectory(workDir)
  const sourcePath = member(directory, databaseFile)
  const snapshotPath = member(directory, snapshotFile)
  if (action === 'export' || action === 'backup') {
    const encrypted = action === 'backup'
    if (extra.length !== Number(encrypted)) throw new Error('An encrypted backup requires one public recovery recipient PEM.')
    if (encrypted) {
      const { sealed, receipt } = sealRecoveryArchive(directory, { databaseFile, organizationId, ownerAccountId, publicKeyFile: extra[0] })
      writePrivateFile(snapshotPath, sealed)
      return receipt
    }
    const archived = createArchive(sourcePath, organizationId, ownerAccountId)
    writePrivateFile(snapshotPath, archiveBytes(archived))
    return archiveSummary(archived)
  }
  if (action === 'unlock-backup') {
    if (extra.length !== 1) throw new Error('Unlocking a backup requires one private recovery recipient PEM.')
    const sealed = readPrivateFile(sourcePath, maximumBytes + backupOverhead)
    const privateKey = readKey(directory, extra[0])
    try {
      const opened = openOrganizationBackup(sealed, privateKey)
      const archived = parseSnapshot(opened, organizationId, ownerAccountId)
      writePrivateFile(snapshotPath, opened)
      return { ...archiveSummary(archived), encryptedSha256: sha256(sealed), encryptedBytes: sealed.length }
    } finally {
      privateKey.fill(0)
    }
  }
  const [output, confirmation] = extra
  const restore = action === 'restore'
  if (restore ? (extra.length !== 2 || !/^[a-f0-9]{64}$/.test(confirmation)) : extra.length !== 0) {
    throw new Error('Restore requires a new database filename and the reviewed preview hash.')
  }
  const archived = parseSnapshot(readPrivateFile(snapshotPath, maximumBytes), organizationId, ownerAccountId)
  return withClone(directory, sourcePath, restore && member(directory, output), (db, sourceIdentity) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const { counts, missing, planSha256 } = plan(db, archived, sourceIdentity)
      const ready = Object.values(counts).every(({ conflict }) => conflict === 0)
      if (!ready) return { ready, counts, planSha256 }
      if (restore && confirmation !== planSha256) throw new Error('Restore preview has changed. Run preview again.')
      const inserts = insertPlannedRows(db, missing)
      if (!restore) return { ready, counts, planSha256 }
      db.exec('COMMIT')
      return { ready, restored: true, counts, inserts, planSha256 }
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK')
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv[2] === '--help') {
      console.log(`Ovelle scoped SQLite recovery. Use a local detached clone in a private operator directory (0700) on Linux or macOS.
Node 22.16+ with --experimental-sqlite is required.

export  PRIVATE_DIR SOURCE.sqlite ORGANIZATION OWNER SNAPSHOT.json
preview PRIVATE_DIR TARGET.sqlite ORGANIZATION OWNER SNAPSHOT.json
restore PRIVATE_DIR TARGET.sqlite ORGANIZATION OWNER SNAPSHOT.json NEW.sqlite PLAN_SHA256
backup PRIVATE_DIR SOURCE.sqlite ORGANIZATION OWNER SEALED.ovelle PUBLIC.pem
unlock-backup PRIVATE_DIR SEALED.ovelle ORGANIZATION OWNER SNAPSHOT.json PRIVATE.pem

Export includes programs, locations, people, scopes, shifts, roles, and private PDF
versions and acknowledgements. Audit account and session references must already
exist in the destination. Protect files containing volunteer records as private data.
Preview checks actual constraints on a temporary clone. Review counts and use its
plan hash to create a new database. The original target is the recovery point.
Encrypted backup uses a separate RSA-3072 recipient in PEM format. Retain only
the encrypted file. Store and use the private recovery key separately from backup
execution. Unlock only in a private recovery workspace, then preview and restore.
Use run-scheduled-backup.mjs for a daily detached source and a protected private
R2 destination. Verify an independent restore before enabling recurring runs.

Keep the recovered copy detached while reviewing it. This script uses no provider
credentials, makes no network requests, and cannot switch application storage.`)
      process.exit(0)
    }
    const result = await runRecoveryCommand(process.argv.slice(2))
    console.log(JSON.stringify(result, null, 2))
    if (result.ready === false) process.exitCode = 2
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
