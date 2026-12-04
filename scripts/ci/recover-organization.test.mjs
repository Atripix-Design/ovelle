import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runScheduledBackup } from '../run-scheduled-backup.mjs'

const command = fileURLToPath(new URL('../recover-organization.mjs', import.meta.url))
const migrations = new URL('../../migrations/', import.meta.url)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const firstPdf = Buffer.from('%PDF-1.7\nFirst private version\n%%EOF')
const secondPdf = Buffer.from('%PDF-1.7\nSecond private version\n%%EOF')

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ovelle-recovery-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function database(filename, mutate) {
    const db = new DatabaseSync(join(dir, filename))
    try { return mutate(db) } finally { db.close() }
  }
  for (const filename of ['source.sqlite', 'target.sqlite']) {
    writeFileSync(join(dir, filename), '', { mode: 0o600 })
    database(filename, db => {
      db.exec('PRAGMA synchronous=OFF; BEGIN')
      for (const filename of readdirSync(migrations).filter(name => /^\d{4}_.*\.sql$/.test(name)).sort()) {
        db.exec(readFileSync(new URL(filename, migrations), 'utf8'))
      }
      db.exec(`
        INSERT INTO accounts(id,email,display_name,email_verified_at,created_at)
        VALUES('owner','private-owner@example.test','Owner',1,1),('other-owner','other@example.test','Other',1,1);
        INSERT INTO organizations(id,name,owner_account_id,created_by_account_id,created_at)
        VALUES('food-bank','Test Food Bank','owner','owner',1),('other-org','Other Organization','other-owner','other-owner',1);
        INSERT INTO sessions(id,account_id,token_digest,transport,method,assurance,account_security_version,created_at,authenticated_at,expires_at)
        VALUES('audit-session','owner','${'d'.repeat(64)}','desktop','password','authenticated',1,1,1,100000);
        INSERT INTO programs(id,organization_id,name) VALUES('other-program','other-org','Another Organization Only');
        INSERT INTO giving_records(organization_id,id,supporter,fund,amount_cents,date,status,interval_count,interval_unit,actor_account_id,session_id,request_id,created_at)
        VALUES('food-bank','future-gift','Private Gift','Pantry',321,'2026-12-01','scheduled',1,'month','owner','audit-session','request',1);
        INSERT INTO giving_square_attempts(state_digest,organization_id,actor_account_id,session_id,transport,environment,generation,created_at,expires_at,status)
        VALUES('${'e'.repeat(64)}','food-bank','owner','audit-session','desktop','sandbox',1,1,100,'started');
      `)
      db.exec('COMMIT')
    })
  }
  database('source.sqlite', db => {
    db.exec(`
      INSERT INTO programs(id,organization_id,name) VALUES('pantry','food-bank','Pantry');
      INSERT INTO locations(id,organization_id,name) VALUES('kitchen','food-bank','Community Kitchen');
      INSERT INTO volunteer_people VALUES('person','food-bank','Fictional Volunteer',1);
      INSERT INTO volunteer_people_scopes VALUES('food-bank','person','pantry','kitchen');
      INSERT INTO volunteer_occurrences VALUES('shift','food-bank','pantry','kitchen','Food sorting',120000,240000,3,'published');
      INSERT INTO volunteer_role_requirements VALUES('food-bank','shift','sorting','Sorting',3);
      INSERT INTO volunteer_assignments VALUES('late-cancellation','food-bank','shift','person','sorting','canceled',1);
      INSERT INTO volunteer_email_outbox(organization_id,assignment_id,recipient_account_id,preference_id,kind,event_key,shift_title,service_starts_at,created_at,updated_at,next_attempt_at)
      VALUES('food-bank','late-cancellation','owner','prior-opt-in','shift_canceled','old-event','Food sorting',120000,15,15,15);
    `)
    const addDocument = db.prepare(`INSERT INTO volunteer_document_versions
      VALUES(?, 'food-bank','person','pantry','kitchen','z-first',?,'Release form',?,?,'owner','audit-session',?,?,1)`)
    addDocument.run('z-first', 1, firstPdf, hash(firstPdf), 'first-request', 'first-upload')
    addDocument.run('a-second', 2, secondPdf, hash(secondPdf), 'second-request', 'second-upload')
    db.exec("INSERT INTO volunteer_document_acknowledgements VALUES('z-first','owner','audit-session','review-request',2)")
  })
  function run(action, filename, extra = [], organization = 'food-bank', owner = 'owner', workspace = dir, output = 'backup.json') {
    return JSON.parse(execFileSync(process.execPath, [
      '--experimental-sqlite', command, action, workspace, filename, organization, owner, output, ...extra,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  }
  return { dir, database, run }
}

function failure(action, pattern, status = 1) {
  assert.throws(action, error => error.status === status && pattern.test([error.stderr, error.stdout].join('\n')))
}

test('private snapshot recovers related records and document bytes in an independent clone', t => {
  const { dir, database, run } = fixture(t)
  const original = readFileSync(join(dir, 'target.sqlite'))
  const copy = run('export', 'source.sqlite')
  assert.equal(copy.rows.volunteer_document_versions, 2)
  assert.equal(statSync(join(dir, 'backup.json')).mode & 0o777, 0o600)
  const archive = readFileSync(join(dir, 'backup.json'), 'utf8')
  for (const excluded of ['private-owner@example.test', 'Private Gift', 'Another Organization Only', 'old-event', 'd'.repeat(64), 'e'.repeat(64)]) {
    assert.equal(archive.includes(excluded), false)
  }
  const preview = run('preview', 'target.sqlite')
  assert.equal(preview.ready, true)
  assert.deepEqual(preview.counts.volunteer_document_versions, { insert: 2, identical: 0, conflict: 0 })
  assert.deepEqual(readFileSync(join(dir, 'target.sqlite')), original)
  const restored = run('restore', 'target.sqlite', ['recovered.sqlite', preview.planSha256])
  assert.equal(restored.inserts, 9)
  assert.equal(statSync(join(dir, 'recovered.sqlite')).mode & 0o777, 0o600)
  assert.deepEqual(readFileSync(join(dir, 'target.sqlite')), original)
  database('recovered.sqlite', db => {
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    assert.equal(db.prepare(`SELECT count(*) total FROM volunteer_occurrences o
      JOIN volunteer_role_requirements r ON r.organization_id=o.organization_id AND r.occurrence_id=o.id
      JOIN programs p ON p.id=o.program_id AND p.organization_id=o.organization_id
      JOIN locations l ON l.id=o.location_id AND l.organization_id=o.organization_id
      WHERE o.organization_id='food-bank' AND r.name='Sorting' AND p.name='Pantry' AND l.name='Community Kitchen'`).get().total, 1)
    const versions = db.prepare(`SELECT v.content, v.document_id, a.created_at FROM volunteer_document_versions v
      LEFT JOIN volunteer_document_acknowledgements a ON a.version_id=v.id
      JOIN volunteer_people_scopes s ON s.organization_id=v.organization_id AND s.person_id=v.person_id
        AND s.program_id=v.program_id AND s.location_id=v.location_id ORDER BY v.version_number`).all()
    assert.deepEqual(versions.map(version => Buffer.from(version.content)), [firstPdf, secondPdf])
    assert.deepEqual(versions.map(version => [version.document_id, version.created_at]), [['z-first', 2], ['z-first', null]])
    assert.equal(db.prepare("SELECT count(*) n FROM programs WHERE organization_id='other-org'").get().n, 1)
    assert.equal(db.prepare('SELECT count(*) n FROM volunteer_email_outbox').get().n, 0)
    assert.equal(db.prepare('SELECT count(*) n FROM volunteer_assignments').get().n, 0)
    assert.deepEqual({ ...db.prepare('SELECT id, amount_cents, status FROM giving_records').get() },
      { id: 'future-gift', amount_cents: 321, status: 'scheduled' })
    assert.equal(db.prepare('SELECT count(*) n FROM giving_square_attempts').get().n, 1)
    assert.equal(db.prepare('SELECT count(*) n FROM giving_schedule_ends').get().n, 0)
  })
  assert.equal(run('preview', 'recovered.sqlite').counts.volunteer_document_versions.identical, 2)
})

test('scope, changed plans, record conflicts and unsafe file permissions fail closed', t => {
  const { dir, database, run } = fixture(t)
  failure(() => run('export', 'source.sqlite', [], 'food-bank', 'other-owner'), /active owner/)
  run('export', 'source.sqlite')
  failure(() => run('preview', 'target.sqlite', [], 'other-org', 'other-owner'), /organization, owner or format/)
  const preview = run('preview', 'target.sqlite')
  failure(() => run('restore', 'target.sqlite', ['source.sqlite', preview.planSha256]), /EEXIST/)
  database('target.sqlite', db => {
    db.exec("INSERT INTO programs(id,organization_id,name) VALUES('added','food-bank','Added after preview')")
  })
  failure(() => run('restore', 'target.sqlite', ['recovered.sqlite', preview.planSha256]), /preview has changed/)
  assert.equal(existsSync(join(dir, 'recovered.sqlite')), false)
  database('target.sqlite', db => {
    db.exec("INSERT INTO programs(id,organization_id,name) VALUES('pantry','food-bank','Changed title')")
  })
  failure(() => run('preview', 'target.sqlite'), /"conflict": 1/, 2)
  assert.equal(existsSync(join(dir, 'recovered.sqlite')), false)
  chmodSync(join(dir, 'backup.json'), 0o640)
  failure(() => run('preview', 'target.sqlite'), /private, regular/)
  symlinkSync(join(dir, 'target.sqlite'), join(dir, 'alias.sqlite'))
  chmodSync(join(dir, 'backup.json'), 0o600)
  failure(() => run('preview', 'alias.sqlite'), /private, regular/)
})

test('preflight refuses a trigger that touches other records', t => {
  const { dir, database, run } = fixture(t)
  run('export', 'source.sqlite')
  database('target.sqlite', db => {
    db.exec(`CREATE TRIGGER unexpected_gift AFTER INSERT ON programs WHEN NEW.organization_id='food-bank' BEGIN
      INSERT INTO giving_records(organization_id,id,supporter,fund,amount_cents,date,status,actor_account_id,session_id,request_id,created_at)
      VALUES('food-bank','new-gift','Unexpected Gift','Pantry',321,'2026-12-01','received','owner','audit-session','request',1);
      END;`)
  })
  failure(() => run('preview', 'target.sqlite'), /unexpected trigger side effect/)
  database('target.sqlite', db => {
    assert.equal(db.prepare('SELECT count(*) n FROM giving_records').get().n, 1)
  })
})

test('altered PDF bytes and missing audit session are never accepted', t => {
  const { dir, database, run } = fixture(t)
  run('export', 'source.sqlite')
  const archive = join(dir, 'backup.json')
  const original = readFileSync(archive, 'utf8')
  const parsed = JSON.parse(original)
  parsed.data.records.volunteer_document_versions[0][8] = Buffer.from('malformed bytes').toString('base64')
  writeFileSync(archive, JSON.stringify(parsed))
  failure(() => run('preview', 'target.sqlite'), /snapshot integrity/)
  parsed.sha256 = hash(JSON.stringify(parsed.data))
  writeFileSync(archive, JSON.stringify(parsed))
  failure(() => run('preview', 'target.sqlite'), /document integrity/)
  writeFileSync(archive, original)
  database('target.sqlite', db => {
    db.exec(`PRAGMA foreign_keys=OFF;
      DROP TRIGGER giving_square_attempt_no_delete;
      DROP TRIGGER giving_records_no_delete;
      DELETE FROM giving_square_attempts; DELETE FROM giving_records; DELETE FROM sessions;`)
  })
  failure(() => run('preview', 'target.sqlite'), /FOREIGN KEY constraint failed/)
})

test('encrypted retention requires only a public key and restores from a separate recovery workspace', t => {
  const { dir, run } = fixture(t)
  const recoveryDir = mkdtempSync(join(tmpdir(), 'ovelle-backup-recovery-'))
  t.after(() => rmSync(recoveryDir, { recursive: true, force: true }))
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  writeFileSync(join(dir, 'recipient.pem'), publicKey, { mode: 0o600 })
  writeFileSync(join(recoveryDir, 'private.pem'), privateKey, { mode: 0o600 })
  writeFileSync(join(recoveryDir, 'target.sqlite'), readFileSync(join(dir, 'target.sqlite')), { mode: 0o600 })

  const receipt = run('backup', 'source.sqlite', ['recipient.pem'], 'food-bank', 'owner', dir, 'sealed.ovelle')
  assert.equal(receipt.rows.volunteer_document_versions, 2)
  assert.equal(existsSync(join(dir, 'backup.json')), false)
  assert.equal(existsSync(join(dir, 'private.pem')), false)
  const bytes = readFileSync(join(dir, 'sealed.ovelle'))
  assert.equal(bytes.length, receipt.encryptedBytes)
  assert.equal(hash(bytes), receipt.encryptedSha256)
  for (const plaintext of ['food-bank', 'Fictional Volunteer', firstPdf, secondPdf]) assert.equal(bytes.includes(plaintext), false)
  assert.equal(statSync(join(dir, 'sealed.ovelle')).mode & 0o777, 0o600)
  failure(() => run('backup', 'source.sqlite', ['recipient.pem'], 'food-bank', 'owner', dir, 'sealed.ovelle'), /EEXIST/)

  const tampered = Buffer.from(bytes)
  tampered[tampered.length - 1] ^= 1
  writeFileSync(join(recoveryDir, 'sealed.ovelle'), tampered, { mode: 0o600 })
  const unlock = (organization = 'food-bank', key = 'private.pem') =>
    run('unlock-backup', 'sealed.ovelle', [key], organization, 'owner', recoveryDir)
  failure(unlock, /authentication failed/)
  assert.equal(existsSync(join(recoveryDir, 'backup.json')), false)
  writeFileSync(join(recoveryDir, 'sealed.ovelle'), bytes)
  writeFileSync(join(recoveryDir, 'wrong.pem'), publicKey, { mode: 0o600 })
  failure(() => unlock('food-bank', 'wrong.pem'), /expected type/)
  const alternate = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  writeFileSync(join(recoveryDir, 'other-recipient.pem'), alternate.privateKey, { mode: 0o600 })
  failure(() => unlock('food-bank', 'other-recipient.pem'), /different recovery recipient/)
  failure(() => unlock('wrong-org'), /organization, owner or format mismatch/)
  assert.deepEqual(unlock(), receipt)

  const preview = run('preview', 'target.sqlite', [], 'food-bank', 'owner', recoveryDir)
  assert.equal(preview.ready, true)
  assert.equal(run('restore', 'target.sqlite', ['recovered.sqlite', preview.planSha256], 'food-bank', 'owner', recoveryDir).inserts, 9)
  const db = new DatabaseSync(join(recoveryDir, 'recovered.sqlite'), { readOnly: true })
  try {
    const rows = db.prepare(`SELECT version_number, content, content_sha256, a.created_at FROM volunteer_document_versions v
      LEFT JOIN volunteer_document_acknowledgements a ON a.version_id=v.id ORDER BY v.version_number`).all()
    assert.deepEqual(rows.map(row => hash(row.content)), [hash(firstPdf), hash(secondPdf)])
    assert.deepEqual(rows.map(row => row.content_sha256), [hash(firstPdf), hash(secondPdf)])
    assert.deepEqual(rows.map(row => row.created_at), [2, null])
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally { db.close() }
})

const snapshotDay = '2026-12-03'

function scheduledFixture(t) {
  const existing = fixture(t)
  const { dir } = existing
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const backupDir = mkdtempSync(join(tmpdir(), 'ovelle-schedule-writer-'))
  t.after(() => rmSync(backupDir, { force: true, recursive: true }))
  writeFileSync(join(backupDir, 'recipient.pem'), publicKey, { mode: 0o600 })
  writeFileSync(join(backupDir, `source-${snapshotDay}.sqlite`), readFileSync(join(dir, 'source.sqlite')), { mode: 0o600 })
  const environment = {
    OVELLE_BACKUP_ORGANIZATION: 'food-bank', OVELLE_BACKUP_OWNER: 'owner',
    OVELLE_BACKUP_PUBLIC_KEY_SHA256: hash(publicKey), OVELLE_BACKUP_R2_ACCOUNT_ID: 'a'.repeat(32),
    OVELLE_BACKUP_R2_BUCKET: 'ovelle-backup-fixture', OVELLE_BACKUP_R2_MANAGED_HOST: `pub-${'b'.repeat(32)}.r2.dev`,
    OVELLE_BACKUP_R2_ACCESS_KEY_ID: 'fixture-access-key', OVELLE_BACKUP_R2_SECRET_ACCESS_KEY: 'fixture-secret-key',
  }
  return { ...existing, backupDir, environment, privateKey }
}

function s3Fixture() {
  const objects = new Map()
  const attempts = []
  const privacyChecks = []
  let lostResponse = false
  const failure = (statusCode, code) => ({ response: {
    statusCode, headers: { 'content-type': 'application/xml' }, body: Readable.from([`<Error><Code>${code}</Code></Error>`]),
  } })
  return {
    objects, attempts, privacyChecks,
    loseNextWriteResponse: () => { lostResponse = true },
    request: async (url, options) => {
      assert.equal(options.redirect, 'error')
      privacyChecks.push(new URL(url).hostname)
      return url.includes('.r2.dev/') ? new Response(null, { status: 403 }) :
        new Response('<Code>InvalidArgument</Code><Message>Authorization</Message>', { status: 400 })
    },
    requestHandler: { async handle(request) {
      assert.equal(request.protocol, 'https:')
      assert.equal(request.hostname, `${'a'.repeat(32)}.r2.cloudflarestorage.com`)
      assert.match(request.path, /^\/ovelle-backup-fixture\/organization-recovery\/v1\/[a-f0-9]{64}\/2026-12-03\.ovelle$/)
      assert.match(request.headers.authorization, /^AWS4-HMAC-SHA256 Credential=fixture-access-key\//)
      assert.equal(JSON.stringify(request.headers).includes('fixture-secret-key'), false)
      attempts.push(request.method)
      const existing = objects.get(request.path)
      if (request.method === 'PUT') {
        assert.equal(request.headers['if-none-match'], '*')
        if (existing) return failure(412, 'PreconditionFailed')
        const bytes = Buffer.from(request.body)
        objects.set(request.path, { bytes, metadata: {
          'x-amz-meta-snapshot-sha256': request.headers['x-amz-meta-snapshot-sha256'],
          'x-amz-meta-encrypted-sha256': request.headers['x-amz-meta-encrypted-sha256'],
        } })
        if (lostResponse) {
          lostResponse = false
          throw new Error('Fixture connection dropped after commit.')
        }
        return { response: { statusCode: 200, headers: {} } }
      }
      assert.equal(request.method, 'GET')
      if (!existing) return failure(404, 'NoSuchKey')
      return { response: { statusCode: 200, headers: {
        'content-length': String(existing.bytes.length), ...existing.metadata,
      }, body: Readable.from([existing.bytes]) } }
    } },
  }
}

test('scheduled encrypted backup verifies lost responses, concurrent retries and independent offline restoration', async t => {
  const { dir, backupDir, environment, privateKey, run, database } = scheduledFixture(t)
  const storage = s3Fixture()
  const options = { environment, ...storage }
  storage.loseNextWriteResponse()
  const [first, concurrent] = await Promise.all([
    runScheduledBackup(backupDir, snapshotDay, options),
    runScheduledBackup(backupDir, snapshotDay, options),
  ])
  const retry = await runScheduledBackup(backupDir, snapshotDay, options)
  assert.equal(storage.objects.size, 1)
  assert.deepEqual(storage.attempts.toSorted(), ['GET', 'GET', 'GET', 'PUT', 'PUT', 'PUT'])
  assert.deepEqual(first, concurrent)
  assert.deepEqual(first, retry)
  assert.equal(retry.reused, true)
  assert.equal(Object.values(retry.rows).reduce((sum, count) => sum + count, 0), 9)
  assert.equal(retry.rows.volunteer_document_versions, 2)
  assert.equal(retry.rows.volunteer_document_acknowledgements, 1)
  assert.equal(storage.privacyChecks.length, 12)
  assert.deepEqual(readdirSync(backupDir).sort(), ['recipient.pem', `source-${snapshotDay}.sqlite`])

  const [object] = storage.objects.values()
  assert.equal(hash(object.bytes), retry.encryptedSha256)
  for (const value of ['Fictional Volunteer', firstPdf, secondPdf]) assert.equal(object.bytes.includes(value), false)
  writeFileSync(join(dir, 'scheduled.ovelle'), object.bytes, { mode: 0o600 })
  writeFileSync(join(dir, 'private.pem'), privateKey, { mode: 0o600 })
  run('unlock-backup', 'scheduled.ovelle', ['private.pem'])
  const archive = readFileSync(join(dir, 'backup.json'), 'utf8')
  for (const value of ['private-owner@example.test', 'Another Organization Only', 'Private Gift', 'old-event', 'd'.repeat(64), 'e'.repeat(64)]) {
    assert.equal(archive.includes(value), false)
  }
  const preview = run('preview', 'target.sqlite')
  assert.equal(preview.ready, true)
  assert.equal(run('restore', 'target.sqlite', ['recovered.sqlite', preview.planSha256]).inserts, 9)
  database('recovered.sqlite', db => {
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    const docs = db.prepare(`SELECT version_number, content, a.created_at
      FROM volunteer_document_versions v LEFT JOIN volunteer_document_acknowledgements a ON a.version_id=v.id
      ORDER BY version_number`).all()
    assert.deepEqual(docs.map(row => hash(row.content)), [hash(firstPdf), hash(secondPdf)])
    assert.deepEqual(docs.map(row => row.created_at), [2, null])
    assert.equal(db.prepare("SELECT count(*) AS count FROM volunteer_email_outbox WHERE event_key='old-event'").get().count, 0)
  })
})

test('scheduled backup refuses missing configuration, unsafe sources or public destinations before upload', async t => {
  const { backupDir, environment } = scheduledFixture(t)
  const forbidRequest = () => assert.fail('Rejected backup reached the network.')
  const options = { environment, request: forbidRequest, requestHandler: { handle: forbidRequest } }
  await assert.rejects(runScheduledBackup(backupDir, '2026-02-30', options), /valid UTC snapshot date/)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, { ...options, environment: {} }), /configured organization/i)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...options, environment: { ...environment, OVELLE_BACKUP_R2_BUCKET: 'ovelle-storage-production' },
  }), /private R2 bucket/)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...options, environment: { ...environment, OVELLE_BACKUP_R2_SECRET_ACCESS_KEY: '' },
  }), /bucket-only credentials/)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...options, environment: { ...environment, OVELLE_BACKUP_OWNER: 'other-owner' },
  }), /organization and active owner/)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...options, environment: { ...environment, OVELLE_BACKUP_PUBLIC_KEY_SHA256: 'f'.repeat(64) },
  }), /pinned file digest/)
  const sidecar = join(backupDir, `source-${snapshotDay}.sqlite-wal`)
  writeFileSync(sidecar, 'fixture sidecar', { mode: 0o600 })
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, options), /detached source/)
  rmSync(sidecar)
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, {
    ...options, request: async () => new Response(null, { status: 200 }),
  }), /did not deny anonymous/)
  assert.deepEqual(readdirSync(backupDir).sort(), ['recipient.pem', `source-${snapshotDay}.sqlite`])
})

test('scheduled backup preserves the first retained object and detects mismatched or tampered readback', async t => {
  const { backupDir, environment } = scheduledFixture(t)
  const storage = s3Fixture()
  const options = { environment, ...storage }
  assert.equal((await runScheduledBackup(backupDir, snapshotDay, options)).reused, false)
  const [object] = storage.objects.values()
  const before = hash(object.bytes)
  const db = new DatabaseSync(join(backupDir, `source-${snapshotDay}.sqlite`))
  try {
    db.exec("UPDATE programs SET name='Changed source' WHERE id='pantry'")
    await assert.rejects(runScheduledBackup(backupDir, snapshotDay, options), /differs from the scheduled snapshot/)
    assert.equal(hash(object.bytes), before)
    db.exec("UPDATE programs SET name='Pantry' WHERE id='pantry'")
  } finally {
    db.close()
  }
  object.bytes[object.bytes.length - 1] ^= 1
  await assert.rejects(runScheduledBackup(backupDir, snapshotDay, options), /encrypted readback integrity/)
  assert.equal(storage.objects.size, 1)
})
