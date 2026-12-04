import { createHash } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync,
  readFileSync, readSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { backup, DatabaseSync } from 'node:sqlite'
import { backupOverhead, openOrganizationBackup, recoveryRecipientSpkiFingerprint, sealOrganizationBackup } from './organization-backup-envelope.mjs'
import {
  format, maximumRecoveryArchiveBytes as maximumBytes, maximumRecoveryRowsPerTable as maximumRows,
  recoveryPdfMaximumBytes, recoveryPdfMinimumBytes, schemas,
} from '../src/cloudflare/stage0/domain/organization-recovery-schema.mjs'
import {
  recordFromValues, requireHistoryPrerequisites, requireNoHistoryDelivery,
  validateArchivedServiceHistory, validateTargetHistoryOrder,
} from './organization-recovery-schema.mjs'
import { assemblePagedRecovery } from './organization-recovery-paged-source.mjs'
import { readScheduledSource, requireBackupDay, writeScheduledSource } from './organization-recovery-source.mjs'

const tables = schemas.get(format)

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
  validateArchiveData(data, organizationId, ownerAccountId)
  return { data, sha256: checksum }
}

function validateArchiveData(data, organizationId, ownerAccountId) {
  const specs = schemas.get(data.format)
  if (!specs || data.organizationId !== organizationId || data.ownerAccountId !== ownerAccountId) {
    throw new Error('Recovery snapshot organization, owner or format mismatch.')
  }
  if (Object.keys(data.records).join(',') !== specs.map(({ name }) => name).join(',')) throw new Error('Unexpected recovery table list.')
  for (const spec of specs) {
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
  if (data.format === format) validateArchivedServiceHistory(data.records)
}

function archiveSummary({ data, sha256 }) {
  return { sha256, rows: Object.fromEntries(schemas.get(data.format).map(({ name }) => [name, data.records[name].length])) }
}

function requireOwner(database, organizationId, ownerAccountId) {
  if (!database.prepare(`SELECT 1 FROM organizations o JOIN accounts a ON a.id=o.owner_account_id
    JOIN organization_memberships m ON m.organization_id=o.id AND m.account_id=a.id
    WHERE o.id=? AND a.id=? AND a.disabled_at IS NULL AND m.state='active' AND m.preset='admin'`)
    .get(organizationId, ownerAccountId)) {
    throw new Error('The requested organization and active owner do not match this database.')
  }
}

function scopedRecords(database, organizationId, specs, target) {
  const records = {}
  let bytes = 0
  for (const { name, columns, order, where, targetWhere } of specs) {
    const scope = target ? (targetWhere ?? where) : where
    const results = database.prepare(
      `SELECT ${columns.join(',')} FROM ${name} WHERE ${scope} ORDER BY ${order} LIMIT ${maximumRows + 1}`,
    ).iterate({ $organization: organizationId })
    records[name] = []
    for (const row of results) {
      const values = columns.map(column => column === 'content' ? Buffer.from(row[column]).toString('base64') : row[column])
      unpack({ columns }, values, organizationId)
      bytes += Buffer.byteLength(JSON.stringify(values)) + 1
      if (bytes > maximumBytes || records[name].length >= maximumRows) throw new Error('Recovery snapshot exceeds scope limits.')
      records[name].push(values)
    }
  }
  return records
}

function snapshot(database, organizationId, ownerAccountId) {
  requireOwner(database, organizationId, ownerAccountId)
  const records = scopedRecords(database, organizationId, tables, false)
  validateDocumentLineage(records, organizationId)
  validateArchivedServiceHistory(records)
  const data = { format, organizationId, ownerAccountId, createdAt: new Date().toISOString(), records }
  return { data, sha256: digest(data) }
}

function unpack(spec, values, organizationId) {
  const row = recordFromValues(spec, values)
  if (Object.hasOwn(row, 'organization_id') && row.organization_id !== organizationId) {
    throw new Error('Recovery row points outside the requested organization.')
  }
  if (values.some(value => value !== null && typeof value !== 'string' && !Number.isSafeInteger(value))) {
    throw new Error('Recovery row has an invalid value.')
  }
  if (Object.hasOwn(row, 'content')) {
    if (typeof row.content !== 'string' || row.content.length > 4 * Math.ceil(recoveryPdfMaximumBytes / 3)) throw new Error('Invalid recovery document content.')
    const bytes = Buffer.from(row.content, 'base64')
    if (bytes.length < recoveryPdfMinimumBytes || bytes.length > recoveryPdfMaximumBytes || bytes.toString('base64') !== row.content || sha256(bytes) !== row.content_sha256) {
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
  const specs = schemas.get(archived.data.format)
  requireOwner(database, organizationId, ownerAccountId)
  const current = scopedRecords(database, organizationId, specs, true)
  validateDocumentLineage(current, organizationId)
  const counts = {}
  const missing = {}
  for (const spec of specs) {
    const existing = new Map(current[spec.name].map(values => {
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
  if (archived.data.format === format && Object.values(counts).every(({ conflict }) => conflict === 0)) {
    validateTargetHistoryOrder(archived.data.records, current)
  }
  const schema = database.prepare(`SELECT type,name,sql FROM sqlite_master
    WHERE sql IS NOT NULL ORDER BY type,name`).all()
  const planSha256 = digest([targetIdentity, schema, archived.sha256, current, counts])
  return { counts, missing, planSha256 }
}

function insertPlannedRows(database, missing, specs, organizationId) {
  const epochTable = database.prepare("SELECT 1 FROM sqlite_master WHERE name='organization_recovery_epochs' AND type='table'").get()
  const epoch = epochTable && database.prepare('SELECT epoch FROM organization_recovery_epochs WHERE organization_id=?')
  const beforeEpoch = epoch && epoch.get(organizationId)?.epoch
  if (epoch && !Number.isSafeInteger(beforeEpoch)) throw new Error('Missing recovery epoch for the requested organization.')
  const before = database.prepare('SELECT total_changes() AS count').get().count
  let inserts = 0
  if (specs === tables) requireHistoryPrerequisites(database, missing)
  for (const { name, columns } of specs) {
    if (missing[name].length === 0) continue
    requireNoHistoryDelivery(database, name, missing[name])
    const insert = database.prepare(`INSERT INTO ${name} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
    for (const row of missing[name]) {
      if (insert.run(...columns.map(column => row[column])).changes !== 1) throw new Error('A recovery row was not inserted.')
      inserts++
    }
  }
  // A migrated clone must add exactly one intended epoch update per recovered
  // row. Counting only that organization's actual delta preserves the veto on
  // all other trigger effects, including cross-organization writes.
  const epochChanges = epoch ? epoch.get(organizationId)?.epoch - beforeEpoch : 0
  if ((epoch && epochChanges !== inserts) ||
      database.prepare('SELECT total_changes() AS count').get().count - before !== inserts + epochChanges) {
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

function createArchive(path, organizationId, ownerAccountId, scheduledDay) {
  const db = privateDatabase(path, true)
  try {
    db.exec('BEGIN')
    if (scheduledDay !== undefined) {
      const prepared = readScheduledSource(db, scheduledDay, maximumBytes)
      if (prepared) return parseSnapshot(prepared, organizationId, ownerAccountId)
    }
    return snapshot(db, organizationId, ownerAccountId)
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK')
    db.close()
  }
}

function readKey(directory, filename) {
  return readPrivateFile(member(directory, filename), 8 * 1024)
}

function requireDetachedSource(path) {
  if (['-wal', '-shm', '-journal'].some(suffix => lstatSync(path + suffix, { throwIfNoEntry: false }))) {
    throw new Error('Scheduled backup requires a detached source without SQLite sidecars.')
  }
}

function requireReadOnlyProducerInput(path) {
  requireDetachedSource(path)
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    privateFile(fstatSync(file))
    const header = Buffer.alloc(20)
    if (readSync(file, header, 0, header.length, 0) !== header.length ||
      header.subarray(0, 16).toString('ascii') !== 'SQLite format 3\0') {
      throw new Error('Prepared backup input must be a detached SQLite database.')
    }
    // SQLite may create WAL/SHM files even on a read-only connection. Require
    // a detached rollback-journal snapshot before opening the producer input.
    if (header[18] !== 1 || header[19] !== 1) {
      throw new Error('Prepare backups from a detached rollback-journal SQLite copy. The producer does not open WAL-mode inputs.')
    }
  } finally {
    closeSync(file)
  }
}

/** The producer sees an approved detached database. The writer only needs the scoped handoff. */
function prepareScheduledBackupSource(directory, databaseFile, organizationId, ownerAccountId, day, outputDirectory) {
  requireBackupDay(day)
  const destination = privateDirectory(outputDirectory)
  if (directory === destination) throw new Error('Use a separate private directory for the scoped backup source.')
  const source = member(directory, databaseFile)
  requireReadOnlyProducerInput(source)
  const archived = createArchive(source, organizationId, ownerAccountId)
  const filename = `source-${day}.sqlite`
  const temporaryDirectory = mkdtempSync(join(destination, '.ovelle-recovery-source-'))
  const temporaryPath = join(temporaryDirectory, 'source.sqlite')
  try {
    closeSync(openSync(temporaryPath, 'wx', 0o600))
    const db = privateDatabase(temporaryPath, false)
    try {
      writeScheduledSource(db, day, archiveBytes(archived))
    } finally {
      db.close()
    }
    linkSync(temporaryPath, member(destination, filename))
    return { day, filename, ...archiveSummary(archived) }
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true })
  }
}

/** Seal in memory so an unattended upload never writes a plaintext archive. */
export function sealRecoveryArchive(workDir, { databaseFile, organizationId, ownerAccountId, publicKeyFile, keySha256, scheduledDay }) {
  if (scheduledDay !== undefined) {
    requireBackupDay(scheduledDay)
    if (keySha256 === undefined) throw new Error('Scheduled backup requires a pinned public recovery key.')
  }
  const directory = privateDirectory(workDir)
  const sourcePath = member(directory, databaseFile)
  const publicKey = readKey(directory, publicKeyFile)
  if (keySha256 !== undefined) {
    if (sha256(publicKey) !== keySha256) throw new Error('Public recovery key does not match the pinned file digest.')
    // Scheduled snapshots must be detached. No accompanying SQLite file can
    // silently provide a different view than the dated input file.
    requireDetachedSource(sourcePath)
  }
  const archived = createArchive(sourcePath, organizationId, ownerAccountId, scheduledDay)
  return sealArchive(archived, publicKey, keySha256 !== undefined)
}

export async function sealPagedRecoveryArchive(workDir, { source, organizationId, ownerAccountId, publicKeyFile, keySha256 }) {
  const publicKey = readKey(privateDirectory(workDir), publicKeyFile)
  if (sha256(publicKey) !== keySha256) throw new Error('Public recovery key does not match the pinned file digest.')
  const recipientKeySha256 = recoveryRecipientSpkiFingerprint(publicKey)
  const { data, requireCurrent } = await assemblePagedRecovery(source, { organizationId, ownerAccountId, recipientKeySha256 })
  validateArchiveData(data, organizationId, ownerAccountId)
  return { ...sealArchive({ data, sha256: digest(data) }, publicKey, true), requireCurrent }
}

function sealArchive(archived, publicKey, pinned) {
  const bytes = archiveBytes(archived)
  try {
    const sealed = sealOrganizationBackup(bytes, publicKey)
    const receipt = { ...archiveSummary(archived), encryptedSha256: sha256(sealed), encryptedBytes: sealed.length }
    // Retries compare the selected records independently of the actual
    // capture timestamp and randomized envelope encryption.
    const { data } = archived
    const snapshotSha256 = pinned ? digest([data.format, data.organizationId, data.ownerAccountId, data.records]) : undefined
    return { sealed, receipt, snapshotSha256 }
  } finally {
    bytes.fill(0)
  }
}

async function runRecoveryCommand([action, workDir, databaseFile, organizationId, ownerAccountId, snapshotFile, ...extra]) {
  if (!['export', 'preview', 'restore', 'backup', 'unlock-backup', 'prepare-backup-source'].includes(action) || ![organizationId, ownerAccountId].every(id =>
    typeof id === 'string' && id.length > 0 && id.length <= 256 && !/\p{Cc}/u.test(id))) {
    throw new Error('Run --help for supported recovery commands and required arguments.')
  }
  const directory = privateDirectory(workDir)
  if (action === 'prepare-backup-source') {
    if (extra.length !== 1) throw new Error('Preparing a backup source requires one private destination directory.')
    return prepareScheduledBackupSource(directory, databaseFile, organizationId, ownerAccountId, snapshotFile, extra[0])
  }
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
      const inserts = insertPlannedRows(db, missing, schemas.get(archived.data.format), organizationId)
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
prepare-backup-source PRIVATE_DIR DETACHED.sqlite ORGANIZATION OWNER UTC_DATE WRITER_PRIVATE_DIR

Export includes programs, locations, people, scopes, shifts, roles, private PDF
versions and acknowledgements, and scoped attendance and service history. The
original audit actors and sessions must already exist in the target. A missing
confirmed assignment requires the target's effective readiness. Restore refuses
history that would enqueue volunteer communications. Protect these files as private.
Preview checks actual constraints on a temporary clone. Review counts and use its
plan hash to create a new database. The original target is the recovery point.
Encrypted backup uses a separate RSA-3072 recipient in PEM format. Retain only
the encrypted file. Store and use the private recovery key separately from backup
execution. Unlock only in a private recovery workspace, then preview and restore.
Use prepare-backup-source with an approved detached rollback-journal database to write one scoped
source-YYYY-MM-DD.sqlite to a separate private writer directory. This handoff
contains private records. Use run-scheduled-backup.mjs to seal it before sending
it to private R2 storage. Verify an independent restore before scheduling.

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
