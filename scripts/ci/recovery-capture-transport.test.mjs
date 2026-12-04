import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { readD1Migrations } from '@cloudflare/vitest-plugin'
import { build } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import test from 'node:test'
import {
  recoveryCaptureMetadataBytes, recoveryCapturePageRequestBytes, recoveryCapturePageResponseBytes, recoveryCaptureRoutes,
} from '../../src/cloudflare/stage0/domain/recovery-capture-protocol.mjs'
import { openOrganizationBackup } from '../organization-backup-envelope.mjs'
import { createRecoveryHttpSource } from '../organization-recovery-http-source.mjs'
import { runScheduledBackup } from '../run-scheduled-backup.mjs'

const origin = 'https://backup-capture-fixture.invalid'
const owner = { organizationId: 'fixture-a', ownerAccountId: 'owner-a' }
const fixtureDay = '2026-12-04'
const file = Buffer.from('%PDF-1.7\nPrivate backup transport fixture\n%%EOF')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

async function workerFixture(t) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 })
  const pem = publicKey.export({ type: 'spki', format: 'pem' })
  const fingerprint = hash(publicKey.export({ type: 'spki', format: 'der' }))
  const scope = { ...owner, recipientKeySha256: fingerprint }
  const token = `ovelle-backup-v2.${randomBytes(32).toString('base64url')}`
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../../src/cloudflare/backup-capture-worker.ts', import.meta.url))],
    bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent',
  })
  let outbound = 0
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-10-06',
    d1Databases: ['DB'], outboundService: () => { outbound++; return new Response(null, { status: 503 }) },
    bindings: {
      OVELLE_BACKUP_CAPTURE_ORIGIN: origin,
      OVELLE_BACKUP_CAPTURE_ORGANIZATION: owner.organizationId,
      OVELLE_BACKUP_CAPTURE_OWNER: owner.ownerAccountId,
      OVELLE_BACKUP_CAPTURE_RECIPIENT_SPKI_SHA256: fingerprint,
      OVELLE_BACKUP_CAPTURE_GRANT: 'fixture-grant',
      OVELLE_BACKUP_CAPTURE_TOKEN_SHA256: createHash('sha256').update(token).digest('base64url'),
    },
  }))
  t.after(async () => {
    try { assert.equal(outbound, 0) } finally { await runtime.dispose() }
  })
  const db = await runtime.getD1Database('DB')
  const migrations = await readD1Migrations(fileURLToPath(new URL('../../migrations/', import.meta.url)))
  for (const migration of migrations) await db.batch(migration.queries.map(sql => db.prepare(sql)))
  const sql = (statement, ...values) => db.prepare(statement).bind(...values)
  await db.batch([
    sql("INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES('owner-a','a@example.test','Owner A',1,1),('owner-b','b@example.test','Owner B',1,1)"),
    sql("INSERT INTO organizations(id,name,owner_account_id,created_by_account_id,created_at) VALUES('fixture-a','Organization A','owner-a','owner-a',1),('fixture-b','Organization B','owner-b','owner-b',1)"),
    sql("INSERT INTO passkey_users(account_id,user_handle) VALUES('owner-a',?)", 'a'.repeat(43)),
    sql(`INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at)
      VALUES('key-a','owner-a','AA',0,'singleDevice',0,'[]','Fixture',1)`),
    sql(`INSERT INTO sessions(id,account_id,token_digest,transport,method,assurance,account_security_version,created_at,
      authenticated_at,passkey_verified_at,expires_at,passkey_credential_id)
      VALUES('session-a','owner-a',?,'desktop','passkey','passkey',1,1,1,1,100000,'key-a')`, 'f'.repeat(64)),
    sql(`INSERT INTO backup_schedule_authorizations(id,organization_id,owner_account_id,issued_session_id,issued_at,recipient_key_sha256)
      VALUES('fixture-grant','fixture-a','owner-a','session-a',2,?)`, fingerprint),
    sql("INSERT INTO programs(id,organization_id,name) VALUES('a-program','fixture-a','Fictional A'),('b-private-program','fixture-b','Private tenant sentinel')"),
    sql("INSERT INTO locations(id,organization_id,name) VALUES('a-location','fixture-a','Fictional venue')"),
    sql("INSERT INTO volunteer_people VALUES('person-a','fixture-a','Fictional volunteer',1)"),
    sql("INSERT INTO volunteer_people_scopes VALUES('fixture-a','person-a','a-program','a-location')"),
    sql("INSERT INTO volunteer_occurrences VALUES('shift-a','fixture-a','a-program','a-location','Sorting',120000,240000,3,'published')"),
    sql("INSERT INTO volunteer_role_requirements VALUES('fixture-a','shift-a','sorting','Sorting',3)"),
    sql("INSERT INTO volunteer_readiness VALUES('fixture-a','shift-a','sorting','person-a','ready','owner-a',5)"),
    sql("INSERT INTO volunteer_assignments VALUES('assignment-a','fixture-a','shift-a','person-a','sorting','confirmed',10)"),
    sql("INSERT INTO volunteer_attendance VALUES('fixture-a','assignment-a',60000,10860000)"),
    sql("INSERT INTO volunteer_hours_submissions VALUES('hours-a','fixture-a','assignment-a',60000,10860000,0,'approved')"),
    sql("INSERT INTO volunteer_hours_decisions VALUES('z-first','fixture-a','hours-a','owner-a','approve',180,NULL,50)"),
    sql("INSERT INTO volunteer_hours_decisions VALUES('a-adjust','fixture-a','hours-a','owner-a','adjust',165,'Reviewed',50)"),
    sql(`INSERT INTO volunteer_document_versions
      VALUES('document-a','fixture-a','person-a','a-program','a-location','document-a',1,'Fixture',unhex(?),?,
      'owner-a','session-a','request-a','document-1',1)`, file.toString('hex'), hash(file)),
  ])
  const direct = (path, body, { headers = {}, service = true, host = origin, method = 'POST' } = {}) =>
    runtime.dispatchFetch(host + path, {
      method, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      headers: {
        ...(service ? { Authorization: `Bearer ${token}` } : {}),
        'Content-Type': 'application/json', ...headers,
      },
    })
  const fetcher = (url, init) => {
    assert.equal(new URL(url).origin, origin)
    assert.deepEqual([init.method, init.redirect, init.credentials, init.cache], ['POST', 'error', 'omit', 'no-store'])
    assert.ok(init.headers.Authorization === `Bearer ${token}`)
    assert.ok(init.signal instanceof AbortSignal)
    assert.equal(init.body.includes(token), false)
    return runtime.dispatchFetch(url, init)
  }
  return { scope, token, pem, privateKey, sql, direct, fetcher }
}

test('dedicated Workerd transport denies browser/foreign/oversized requests and fences stale or revoked cursors', async t => {
  const { direct, scope, sql } = await workerFixture(t)
  const { open, page, final } = recoveryCaptureRoutes
  const reject = async (response, status, error) => {
    const result = await response
    assert.equal(result.status, status)
    assert.equal(result.headers.get('Cache-Control'), 'no-store')
    assert.equal(result.headers.get('Set-Cookie'), null)
    assert.equal(result.headers.get('Referrer-Policy'), 'no-referrer')
    assert.deepEqual(await result.json(), { error })
  }
  await reject(direct(open, scope, { service: false }), 401, 'unauthenticated')
  await reject(direct(open, scope, { headers: { Authorization: `Bearer ovelle-backup-v2.${randomBytes(32).toString('base64url')}` } }),
    401, 'unauthenticated')
  await reject(direct(open, scope, { headers: { Authorization: `Bearer ${randomBytes(32).toString('base64url')}` } }), 401, 'unauthenticated')
  await reject(direct(open, scope, { headers: { Cookie: '__Host-ovelle_session=fixture' } }), 401, 'unauthenticated')
  await reject(direct(open, scope, { headers: { Origin: origin } }), 401, 'unauthenticated')
  await reject(direct(open, scope, { host: 'https://wrong-origin.invalid' }), 404, 'not_found')
  await reject(direct(open + '?test=1', scope), 404, 'not_found')
  await reject(direct(open + '/', scope), 404, 'not_found')
  await reject(direct(open, scope, { method: 'GET' }), 404, 'not_found')
  await reject(direct(open, { ...scope, organizationId: 'fixture-b' }), 403, 'forbidden')
  await reject(direct(open, { ...scope, ownerAccountId: 'owner-b' }), 403, 'forbidden')
  await reject(direct(open, { ...scope, recipientKeySha256: 'a'.repeat(64) }), 403, 'forbidden')
  await reject(direct(open, { ...scope, surplus: 'x'.repeat(recoveryCaptureMetadataBytes) }), 400, 'invalid_input')
  const opened = await direct(open, scope)
  assert.equal(opened.status, 200)
  const pin = await opened.json()
  await reject(direct(page, { pin, table: 'programs', cursor: null, overflow: 'x'.repeat(recoveryCapturePageRequestBytes) }),
    400, 'invalid_input')
  assert.deepEqual({ ...pin, epoch: null }, { ...scope, id: 'fixture-grant', epoch: null })
  const programs = await (await direct(page, { pin, table: 'programs', cursor: null })).json()
  assert.deepEqual(programs.rows, [['a-program', 'fixture-a', 'Fictional A', 1, null]])
  await reject(direct(page, { pin, table: 'sessions', cursor: null }), 400, 'invalid_input')
  await reject(direct(page, { pin, table: 'programs', cursor: { ...programs.next, table: 'locations' } }), 400, 'invalid_input')
  await reject(direct(page, { pin, table: 'programs', cursor: { ...programs.next, key: ['b-private-program'] } }), 400, 'invalid_input')
  await reject(direct(page, { pin, table: 'programs', cursor: { ...programs.next, grant: { ...pin, organizationId: 'fixture-b' } } }), 403, 'forbidden')
  await reject(direct(final, { pin: { ...pin, id: 'different-grant' } }), 403, 'forbidden')
  const end = await (await direct(page, { pin, table: 'programs', cursor: programs.next })).json()
  assert.deepEqual(end, { rows: [], next: null, encodedBytes: 2 })
  assert.equal((await direct(final, { pin })).status, 204)
  await sql("UPDATE programs SET name='In-scope change' WHERE id='a-program'").run()
  await reject(direct(page, { pin, table: 'programs', cursor: programs.next }), 409, 'conflict')
  await reject(direct(final, { pin }), 409, 'conflict')
  const current = await (await direct(open, scope)).json()
  await sql(`UPDATE backup_schedule_authorizations SET state='revoked',finished_session_id='session-a',finished_at=3
    WHERE id='fixture-grant'`).run()
  await reject(direct(open, scope), 409, 'conflict')
  await reject(direct(final, { pin: current }), 409, 'conflict')
})

test('real Workerd pages cross the Node client and seal through the create-only runner', async t => {
  const fixture = await workerFixture(t)
  const { pem, privateKey, token, fetcher, sql } = fixture
  const directory = mkdtempSync(join(tmpdir(), 'ovelle-backup-transport-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'recipient.pem'), pem, { mode: 0o600 })
  const events = []
  let invalidate = false
  const request = async (url, init) => {
    const target = new URL(url)
    if (target.origin !== origin) return new Response(null, { status: 403 })
    const path = target.pathname
    events.push(path)
    if (invalidate && path === recoveryCaptureRoutes.final) {
      await sql("UPDATE programs SET name='Changed before upload' WHERE id='a-program'").run()
    }
    return fetcher(url, init)
  }
  let object
  const options = {
    environment: {
      OVELLE_BACKUP_ORGANIZATION: owner.organizationId, OVELLE_BACKUP_OWNER: owner.ownerAccountId,
      OVELLE_BACKUP_PUBLIC_KEY_SHA256: hash(pem), OVELLE_BACKUP_R2_ACCOUNT_ID: 'a'.repeat(32),
      OVELLE_BACKUP_R2_BUCKET: 'ovelle-backup-fixture', OVELLE_BACKUP_R2_MANAGED_HOST: `pub-${'b'.repeat(32)}.r2.dev`,
      OVELLE_BACKUP_R2_ACCESS_KEY_ID: 'fixture-writer', OVELLE_BACKUP_R2_SECRET_ACCESS_KEY: 'fixture-secret',
      OVELLE_BACKUP_CAPTURE_ORIGIN: origin, OVELLE_BACKUP_CAPTURE_TOKEN: token,
    },
    request,
    requestHandler: { async handle(request) {
      events.push(request.method)
      if (request.method === 'PUT') {
        assert.equal(request.headers['if-none-match'], '*')
        assert.match(request.headers.authorization, /Credential=fixture-writer\//)
        assert.ok(!JSON.stringify(request.headers).includes(token))
        object = { bytes: Buffer.from(request.body), headers: {
          'x-amz-meta-snapshot-sha256': request.headers['x-amz-meta-snapshot-sha256'],
          'x-amz-meta-encrypted-sha256': request.headers['x-amz-meta-encrypted-sha256'],
        } }
        return { response: { statusCode: 200, headers: {} } }
      }
      assert.equal(request.method, 'GET')
      return { response: { statusCode: 200, headers: {
        'content-length': String(object.bytes.length), ...object.headers,
      }, body: Readable.from([object.bytes]) } }
    } },
  }
  const incompleteEnvironment = { ...options.environment, OVELLE_BACKUP_CAPTURE_TOKEN: undefined }
  await assert.rejects(runScheduledBackup(directory, fixtureDay, { ...options, environment: incompleteEnvironment }),
    /fixed HTTPS origin and backup service credential/)
  assert.deepEqual(events, [])
  const result = await runScheduledBackup(directory, fixtureDay, options)
  assert.deepEqual(events.slice(-3), [recoveryCaptureRoutes.final, 'PUT', 'GET'])
  assert.equal(result.rows.volunteer_document_versions, 1)
  assert.equal(hash(object.bytes), result.encryptedSha256)
  assert.deepEqual(readdirSync(directory), ['recipient.pem'])
  const archived = openOrganizationBackup(object.bytes, privateKey.export({ type: 'pkcs8', format: 'pem' }))
  const { data } = JSON.parse(archived.toString('utf8'))
  assert.equal(data.organizationId, owner.organizationId)
  assert.equal(data.ownerAccountId, owner.ownerAccountId)
  assert.deepEqual(data.records.volunteer_hours_decisions.map(row => row[5]), [180, 165])
  assert.equal(hash(Buffer.from(data.records.volunteer_document_versions[0][8], 'base64')), hash(file))
  for (const excluded of ['b-private-program', 'a@example.test', 'f'.repeat(64), token]) assert.equal(archived.includes(excluded), false)
  archived.fill(0)
  invalidate = true
  events.length = 0
  await assert.rejects(runScheduledBackup(directory, fixtureDay, options), /service denied/)
  assert.equal(events.at(-1), recoveryCaptureRoutes.final)
  assert.equal(events.includes('PUT'), false)
  assert.equal(events.includes('GET'), false)
  assert.deepEqual(readdirSync(directory), ['recipient.pem'])
})

test('Node capture client rejects insecure origins, unsafe response metadata and both byte ceilings', async () => {
  const token = `ovelle-backup-v2.${randomBytes(32).toString('base64url')}`
  for (const bad of ['http://example.test', 'https://example.test/path', 'https://user@example.test']) {
    assert.throws(() => createRecoveryHttpSource({ origin: bad, token }), /fixed HTTPS origin/)
  }
  const closed = () => assert.fail('Invalid capture request reached fetch.')
  const source = createRecoveryHttpSource({ origin, token, fetcher: closed })
  await assert.rejects(source.open({ overflow: 'x'.repeat(recoveryCaptureMetadataBytes) }), /request exceeds/)
  const unsafeResponse = headers => createRecoveryHttpSource({
    origin, token, fetcher: async () => new Response('{}', { headers }),
  })
  await assert.rejects(unsafeResponse({ 'Content-Type': 'application/json' }).open({}), /private delivery/)
  await assert.rejects(unsafeResponse({
    'Cache-Control': 'no-store', 'Content-Type': 'application/json', 'Set-Cookie': 'unsafe=true',
  }).open({}), /private delivery/)
  await assert.rejects(unsafeResponse({
    'Cache-Control': 'no-store', 'Content-Type': 'application/json', 'Content-Length': recoveryCapturePageResponseBytes + 1,
  }).readPage({}, 'programs', null), /invalid backup capture response/i)
  const streamed = createRecoveryHttpSource({
    origin, token, fetcher: async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(recoveryCaptureMetadataBytes))
        controller.enqueue(new Uint8Array(1))
        controller.close()
      },
    }), { headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' } }),
  })
  await assert.rejects(streamed.open({}), /response exceeds/)
  const failed = createRecoveryHttpSource({
    origin, token, fetcher: async () => new Response(new ReadableStream({
      start(controller) { controller.error(new Error(token)) },
    }), { headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' } }),
  })
  await assert.rejects(failed.open({}), { message: 'Backup capture service response failed.' })
})
