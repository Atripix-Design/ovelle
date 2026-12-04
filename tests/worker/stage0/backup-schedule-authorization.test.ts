import { applyD1Migrations, env, type D1Migration } from 'cloudflare:test'
import { beforeAll, beforeEach, expect, it } from 'vitest'
import {
  authorizeBackupSchedule, backupScheduleCapturePredicate, readBackupScheduleAuthorization, revokeBackupSchedule,
  type BackupScheduleAuthorization,
} from '../../../src/cloudflare/stage0/backup/schedule-authorization'
import {
  pinRecoveryCaptureEpoch, recoveryCaptureEpochPredicate, type RecoveryCaptureEpoch,
} from '../../../src/cloudflare/stage0/backup/recovery-capture-epoch'
import {
  readRecoveryCapturePage, requireCurrentRecoveryCapture,
  type RecoveryCaptureCursor,
} from '../../../src/cloudflare/stage0/backup/recovery-capture-pages'
import {
  format as recoveryFormat, recoveryCapturePageBytes, recoveryCapturePageRows, schemas as recoverySchemas,
} from '../../../src/cloudflare/stage0/domain/organization-recovery-schema.mjs'
import { issueSession, prepareSessionIssuance, revokeSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { Bindings } from '../../../src/cloudflare/stage0/db'
import type { CommandContext, Principal } from '../../../src/cloudflare/stage0/contracts'
import { acceptOwnershipTransfer, requestOwnershipTransfer } from '../../../src/cloudflare/stage0/staff/ownership'
import { databaseFixture } from './database'

let f: Awaited<ReturnType<typeof databaseFixture>>
let owner: Principal
let otherOwner: Principal
let admin: Principal
let firstKey: ArrayBuffer
let secondKey: ArrayBuffer

async function publicKey(modulusLength: number) {
  const pair = await crypto.subtle.generateKey({
    name: 'RSA-OAEP', modulusLength, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256',
  }, true, ['encrypt', 'decrypt'])
  if (!('publicKey' in pair)) throw new Error('Expected an RSA test key pair.')
  const key = await crypto.subtle.exportKey('spki', pair.publicKey)
  if (!(key instanceof ArrayBuffer)) throw new Error('Expected a binary test public key.')
  return key
}

beforeAll(async () => {
  [firstKey, secondKey] = await Promise.all([publicKey(3072), publicKey(3072)])
})

async function boundPasskey(accountId: string) {
  const time = f.ctx.clock.now()
  const credential = `test-passkey-${accountId}`
  await f.execute('INSERT OR IGNORE INTO passkey_users(account_id,user_handle) VALUES(?,?)', accountId, accountId.repeat(43)).run()
  await f.execute(`INSERT OR IGNORE INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at)
    VALUES(?,?,'AA',0,'singleDevice',0,'[]','Fixture',?)`, credential, accountId, time).run()
  const { issued, insert } = await prepareSessionIssuance(f.ctx, {
    id: f.ctx.ids.next(), account_id: accountId, method: 'passkey', assurance: 'passkey', transport: 'browser',
    account_security_version: 1, external_identity_id: null, external_identity_version: null,
    connection_id: null, connection_version: null, created_at: time, authenticated_at: time,
    passkey_verified_at: time, expires_at: time + 3_600_000, passkey_credential_id: credential,
  })
  await insert.run()
  return issued.principal
}

beforeEach(async () => {
  f = await databaseFixture()
  owner = await boundPasskey('a')
  otherOwner = await boundPasskey('b')
  admin = await boundPasskey('c')
})

function command(principal = owner, idempotencyKey = 'backup-schedule-fixture-001'): CommandContext {
  return { ...f.ctx, principal, idempotencyKey }
}

function issue(principal = owner, organizationId = 'org-a', key = firstKey, previous: string | null = null) {
  return authorizeBackupSchedule(command(principal), {
    organizationId, recipientPublicKey: key, expectedAuthorizationId: previous,
  })
}

function selection(grant: BackupScheduleAuthorization, organization: string) {
  const b = new Bindings()
  const scoped = b.add(organization)
  const policy = backupScheduleCapturePredicate(b, grant, 'p.organization_id')
  return f.db.prepare(`SELECT p.id FROM programs p WHERE p.organization_id=${scoped} AND (${policy}) ORDER BY p.id`)
    .bind(...b.values)
}

async function capture(grant: BackupScheduleAuthorization, organization = grant.organizationId) {
  const [result] = await f.db.batch<{ id: string }>([selection(grant, organization)])
  return result.results.map(({ id }) => id)
}

it('binds a canonical RSA-3072 public key and fences every capture row by organization', async () => {
  expect(await readBackupScheduleAuthorization(command(), 'org-a')).toBeNull()
  const a = await issue()
  const b = await issue(otherOwner, 'org-b')
  const fingerprint = new Uint8Array(await crypto.subtle.digest('SHA-256', firstKey))
  expect(a.recipientKeySha256).toBe(Array.from(fingerprint, byte => byte.toString(16).padStart(2, '0')).join(''))
  expect(await readBackupScheduleAuthorization(command(), 'org-a')).toEqual(a)
  expect(await capture(a)).toEqual(['a1', 'a2'])
  expect(await capture(b)).toEqual(['b1'])
  expect(await capture(a, 'org-b')).toEqual([])
  expect(await capture({ ...a, organizationId: 'org-b' })).toEqual([])
  expect(await capture({ ...a, recipientKeySha256: 'a'.repeat(64) })).toEqual([])
  await expect(issue(owner, 'org-b')).rejects.toMatchObject({ code: 'conflict' })
  await expect(issue(admin)).rejects.toMatchObject({ code: 'conflict' })
  await expect(readBackupScheduleAuthorization(command(otherOwner), 'org-a')).rejects.toMatchObject({ code: 'forbidden' })
  await expect(revokeBackupSchedule(command(otherOwner), 'org-a', a.id)).rejects.toMatchObject({ code: 'conflict' })
  await expect(issue(owner, 'org-a', new ArrayBuffer(64), a.id)).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(issue(owner, 'org-a', await publicKey(2048), a.id)).rejects.toMatchObject({ code: 'invalid_input' })
  expect(await capture(a)).toEqual(['a1', 'a2'])
})

it('requires a recent key-bound live owner session to manage the schedule and survives ordinary logout', async () => {
  const password = (await issueSession(f.ctx, { accountId: 'a', method: 'password' }, 'browser')).principal
  const unbound = (await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')).principal
  await expect(issue(password)).rejects.toMatchObject({ code: 'conflict' })
  await expect(issue(unbound)).rejects.toMatchObject({ code: 'conflict' })
  const original = await issue()
  f.advance(300_000)
  await expect(issue(owner, 'org-a', secondKey, original.id)).rejects.toMatchObject({ code: 'conflict' })
  await expect(revokeBackupSchedule(command(), 'org-a', original.id)).rejects.toMatchObject({ code: 'conflict' })
  await revokeSession(f.ctx, owner, owner.sessionId)
  expect(await capture(original)).toEqual(['a1', 'a2'])
  const fresh = await boundPasskey('a')
  await f.execute("UPDATE passkey_credentials SET disabled_at=?,version=version+1 WHERE id='test-passkey-a'", f.ctx.clock.now()).run()
  await expect(issue(fresh, 'org-a', secondKey, original.id)).rejects.toMatchObject({ code: 'conflict' })
})

it('rotates one current authorization atomically and fences old or reused key grants', async () => {
  const first = await issue()
  await f.execute(`CREATE TRIGGER fixture_reject_backup_issue BEFORE INSERT ON backup_schedule_authorizations
    BEGIN SELECT RAISE(ABORT,'fixture_reject_backup_issue'); END`).run()
  await expect(issue(owner, 'org-a', secondKey, first.id)).rejects.toThrow('fixture_reject_backup_issue')
  expect(await capture(first)).toEqual(['a1', 'a2'])
  await f.execute('DROP TRIGGER fixture_reject_backup_issue').run()
  const results = await Promise.allSettled([
    issue(owner, 'org-a', secondKey, first.id),
    issue(owner, 'org-a', firstKey, first.id),
  ])
  const winner = results.find(result => result.status === 'fulfilled')
  if (!winner) throw new Error('Missing successful replacement')
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results.find(result => result.status === 'rejected')?.reason).toMatchObject({ code: 'conflict' })
  expect(await capture(first)).toEqual([])
  expect(await capture(winner.value)).toEqual(['a1', 'a2'])
  const rotated = await issue(owner, 'org-a', secondKey, winner.value.id)
  expect(await capture(winner.value)).toEqual([])
  expect(await capture(rotated)).toEqual(['a1', 'a2'])
  expect(await f.execute("SELECT count(*) AS n FROM backup_schedule_authorizations WHERE state='active'").first('n')).toBe(1)
})

it('revokes the exact grant in storage and suppresses capture in the same D1 transaction', async () => {
  const original = await issue()
  const [, claimed] = await f.db.batch<{ id: string }>([
    f.execute("UPDATE backup_schedule_authorizations SET state='revoked',finished_session_id=?,finished_at=? WHERE id=?",
      owner.sessionId, f.ctx.clock.now(), original.id),
    selection(original, 'org-a'),
  ])
  expect(claimed.results).toEqual([])
  expect(await readBackupScheduleAuthorization(command(), 'org-a')).toBeNull()
  const renewed = await issue()
  expect(renewed.recipientKeySha256).toBe(original.recipientKeySha256)
  expect(await capture(original)).toEqual([])
  await expect(revokeBackupSchedule(command(), 'org-a', original.id)).rejects.toMatchObject({ code: 'conflict' })
  await revokeBackupSchedule(command(), 'org-a', renewed.id)
  expect(await capture(renewed)).toEqual([])
  await expect(f.execute("UPDATE backup_schedule_authorizations SET state='active' WHERE id=?", renewed.id).run())
    .rejects.toThrow('backup_schedule_authorization_immutable')
})

it('permanently retires the grant through normal ownership transfer, even when ownership returns', async () => {
  const original = await issue()
  const first = await requestOwnershipTransfer(command(owner, 'backup-transfer-out-request'), {
    organizationId: 'org-a', targetMembershipId: 'mc-a', expectedOwnerVersion: 1, expectedTargetVersion: 1,
  })
  await acceptOwnershipTransfer(command(admin, 'backup-transfer-out-accept'), {
    organizationId: 'org-a', transferId: first.id, expectedVersion: 1,
  })
  expect(await capture(original)).toEqual([])
  expect(await readBackupScheduleAuthorization(command(admin), 'org-a')).toBeNull()
  await expect(issue(owner)).rejects.toMatchObject({ code: 'conflict' })
  const successor = await issue(admin)
  expect(await capture(successor)).toEqual(['a1', 'a2'])
  const ownerMembershipVersion = await f.execute("SELECT version FROM organization_memberships WHERE id='owner:org-a'").first<number>('version')
  if (ownerMembershipVersion === null) throw new Error('Missing owner membership')
  const back = await requestOwnershipTransfer(command(admin, 'backup-transfer-back-request'), {
    organizationId: 'org-a', targetMembershipId: 'owner:org-a', expectedOwnerVersion: 2, expectedTargetVersion: ownerMembershipVersion,
  })
  await acceptOwnershipTransfer(command(owner, 'backup-transfer-back-accept'), {
    organizationId: 'org-a', transferId: back.id, expectedVersion: 1,
  })
  expect(await capture(original)).toEqual([])
  expect(await capture(successor)).toEqual([])
  expect(await capture(await issue())).toEqual(['a1', 'a2'])
})

function epochProgramPage(pin: RecoveryCaptureEpoch, after: string) {
  const b = new Bindings()
  const policy = recoveryCaptureEpochPredicate(b, pin, 'p.organization_id')
  const cursor = b.add(after)
  return f.db.prepare(`SELECT p.id FROM programs p WHERE (${policy}) AND p.id>${cursor} ORDER BY p.id LIMIT 1`)
    .bind(...b.values).first<string>('id')
}

async function epochFor(organization: string) {
  return f.execute('SELECT epoch FROM organization_recovery_epochs WHERE organization_id=?', organization).first<number>('epoch')
}

it('changes the owning epoch on archive mutations and suppresses a stale next page', async () => {
  const grant = await issue()
  const pin = await pinRecoveryCaptureEpoch(f.db, grant)
  if (!pin) throw new Error('Missing capture epoch')
  expect(await epochProgramPage(pin, '')).toBe('a1')
  await f.execute("UPDATE programs SET name=name WHERE id='a1'").run()
  await f.execute("UPDATE organizations SET name='A renamed' WHERE id='org-a'").run()
  await f.execute("UPDATE programs SET name='B changed' WHERE id='b1'").run()
  expect(await epochFor('org-a')).toBe(pin.epoch)
  expect(await epochProgramPage(pin, 'a1')).toBe('a2')
  const previousOther = await epochFor('org-b')
  if (previousOther === null) throw new Error('Missing second organization epoch')
  await f.execute("UPDATE programs SET organization_id='org-b' WHERE id='a2'").run()
  expect(await epochFor('org-a')).toBe(pin.epoch + 1)
  expect(await epochFor('org-b')).toBe(previousOther + 1)
  expect(await epochProgramPage(pin, 'a1')).toBeNull()
  const newer = await pinRecoveryCaptureEpoch(f.db, grant)
  if (!newer) throw new Error('Missing refreshed capture epoch')
  expect(await epochProgramPage(newer, '')).toBe('a1')
  expect(await epochProgramPage(newer, 'a1')).toBeNull()
  await f.execute("INSERT INTO programs(id,organization_id,name) VALUES('a-new','org-a','Added')").run()
  expect(await epochFor('org-a')).toBe(newer.epoch + 1)
  await f.execute("DELETE FROM programs WHERE id='a-new'").run()
  expect(await epochFor('org-a')).toBe(newer.epoch + 2)
})

it('keeps epochs stable on transaction rollback and protects monotonic state', async () => {
  const grant = await issue()
  const pin = await pinRecoveryCaptureEpoch(f.db, grant)
  if (!pin) throw new Error('Missing capture epoch')
  await expect(f.db.batch([
    f.execute("UPDATE programs SET name='Rolled back' WHERE id='a1'"),
    f.execute("INSERT INTO programs(id,organization_id,name) VALUES('bad-fk','missing','Veto')"),
  ])).rejects.toThrow()
  expect(await f.execute("SELECT name FROM programs WHERE id='a1'").first('name')).toBe('A1')
  expect(await epochFor('org-a')).toBe(pin.epoch)
  expect(await epochProgramPage(pin, 'a1')).toBe('a2')
  await expect(f.execute("UPDATE organization_recovery_epochs SET epoch=0 WHERE organization_id='org-a'").run())
    .rejects.toThrow('recovery_epoch_immutable')
  await expect(f.execute("DELETE FROM organization_recovery_epochs WHERE organization_id='org-a'").run())
    .rejects.toThrow('recovery_epoch_immutable')
  await revokeBackupSchedule(command(), 'org-a', grant.id)
  expect(await epochFor('org-a')).toBe(pin.epoch)
  expect(await epochProgramPage(pin, '')).toBeNull()
  expect(await pinRecoveryCaptureEpoch(f.db, grant)).toBeNull()
})

it('invalidates pins for document bytes, acknowledgements, attendance and service corrections', async () => {
  const grant = await issue()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_people VALUES('person','org-a','Fictional Volunteer',1)"),
    f.execute("INSERT INTO volunteer_people_scopes VALUES('org-a','person','a1','ax')"),
    f.execute("INSERT INTO volunteer_occurrences VALUES('shift','org-a','a1','ax','Sorting',120000,240000,3,'published')"),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','shift','sorting','Sorting',3)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','shift','sorting','person','ready','a',5)"),
    f.execute("INSERT INTO volunteer_assignments VALUES('assignment','org-a','shift','person','sorting','confirmed',1)"),
    f.execute("INSERT INTO volunteer_attendance VALUES('org-a','assignment',60000,10860000)"),
    f.execute("INSERT INTO volunteer_hours_submissions VALUES('hours','org-a','assignment',60000,10860000,0,'approved')"),
    f.execute("INSERT INTO volunteer_hours_decisions VALUES('approval','org-a','hours','a','approve',180,NULL,50)"),
  ])
  const pin = await pinRecoveryCaptureEpoch(f.db, grant)
  if (!pin) throw new Error('Missing capture epoch')
  const previousOther = await epochFor('org-b')
  const content = new TextEncoder().encode('%PDF-1.7\nFictional PDF\n%%EOF')
  const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  const hash = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', content)))
  await f.db.batch([
    f.execute(`INSERT INTO volunteer_document_versions
      VALUES('doc','org-a','person','a1','ax','doc',1,'Fixture',unhex(?),?,'a',?,'file-request','file-command',1)`,
    hex(content), hash, owner.sessionId),
    f.execute("INSERT INTO volunteer_document_acknowledgements VALUES('doc','a',?,'ack-request',2)", owner.sessionId),
    f.execute("UPDATE volunteer_attendance SET checked_out_at=10020000 WHERE assignment_id='assignment'"),
    f.execute("INSERT INTO volunteer_hours_decisions VALUES('adjustment','org-a','hours','a','adjust',165,'Reviewed',51)"),
  ])
  expect(await epochFor('org-a')).toBe(pin.epoch + 4)
  expect(await epochFor('org-b')).toBe(previousOther)
  expect(await epochProgramPage(pin, '')).toBeNull()
  expect(await f.execute("SELECT approved_minutes FROM volunteer_hours_decisions WHERE id='adjustment'").first('approved_minutes')).toBe(165)
  const refreshed = await pinRecoveryCaptureEpoch(f.db, grant)
  if (!refreshed) throw new Error('Missing refreshed capture epoch')
  const transfer = await requestOwnershipTransfer(command(owner, 'epoch-owner-transfer-request'), {
    organizationId: 'org-a', targetMembershipId: 'mc-a', expectedOwnerVersion: 1, expectedTargetVersion: 1,
  })
  await acceptOwnershipTransfer(command(admin, 'epoch-owner-transfer-accept'), {
    organizationId: 'org-a', transferId: transfer.id, expectedVersion: 1,
  })
  expect(await epochFor('org-a')).toBe(refreshed.epoch + 1)
  expect(await epochProgramPage(refreshed, '')).toBeNull()
})

it('provisions epochs for populated and newly created organizations across the migration', async () => {
  const migrations = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS
  const epochIndex = migrations.findIndex(migration => migration.name.endsWith('_recovery_capture_epoch.sql'))
  expect(epochIndex).toBeGreaterThan(0)
  f = await databaseFixture(epochIndex)
  await f.execute("UPDATE programs SET name='Prior production-style state' WHERE id='a1'").run()
  await applyD1Migrations(f.db, migrations.slice(0, epochIndex + 1))
  expect(await epochFor('org-a')).toBe(0)
  expect(await epochFor('org-b')).toBe(0)
  expect(await f.execute("SELECT name FROM programs WHERE id='a1'").first('name')).toBe('Prior production-style state')
  await f.execute("INSERT INTO organizations(id,name,owner_account_id,created_by_account_id,created_at) VALUES('org-d','D','d','d',?)",
    f.ctx.clock.now()).run()
  const initial = await epochFor('org-d')
  // SQLite may run the owner membership bootstrap before or after epoch seeding.
  if (initial === null) throw new Error('Missing new organization epoch')
  expect([0, 1]).toContain(initial)
  await f.execute("INSERT INTO programs(id,organization_id,name) VALUES('d1','org-d','First program')").run()
  expect(await epochFor('org-d')).toBe(initial + 1)
  expect((await f.execute('PRAGMA foreign_key_check').all()).results).toEqual([])
})

async function capturePin(principal = owner, organization = 'org-a') {
  const pinned = await pinRecoveryCaptureEpoch(f.db, await issue(principal, organization))
  if (!pinned) throw new Error('Missing capture pin')
  return pinned
}

async function readCaptureTable(pin: RecoveryCaptureEpoch, table: string) {
  const records: (string | number | null)[][] = []
  let next: RecoveryCaptureCursor | null = null
  do {
    const page = await readRecoveryCapturePage(f.db, pin, table, next)
    const encoded = new TextEncoder().encode(JSON.stringify(page.rows))
    expect(page.encodedBytes).toBe(encoded.length)
    expect(page.encodedBytes).toBeLessThanOrEqual(recoveryCapturePageBytes)
    expect(page.rows.length).toBeLessThanOrEqual(recoveryCapturePageRows)
    records.push(...page.rows)
    next = page.next
  } while (next)
  return records
}

const toHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

async function documentFixture() {
  for (const [organization, program, location] of [['org-a', 'a1', 'ax'], ['org-b', 'b1', 'bx']]) {
    await f.db.batch([
      f.execute('INSERT INTO volunteer_people VALUES(?,?,?,1)', 'person-' + organization, organization, 'Fictional Volunteer'),
      f.execute('INSERT INTO volunteer_people_scopes VALUES(?,?,?,?)', organization, 'person-' + organization, program, location),
    ])
  }
  const bytes = new TextEncoder().encode('%PDF-1.7\nFictional PDF\n%%EOF')
  const digest = toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
  const addVersion = (id: string, organization = 'org-a', spec = 'unhex(?)', hash = digest) => {
    const principal = organization === 'org-a' ? owner : otherOwner
    return f.execute(`INSERT INTO volunteer_document_versions
      VALUES(?,?,?,?,?,?,1,'Fixture',${spec},?,?,?,? ,?,1)`, id, organization, 'person-' + organization,
    organization === 'org-a' ? 'a1' : 'b1', organization === 'org-a' ? 'ax' : 'bx',
    id, toHex(bytes), hash, principal.accountId, principal.sessionId, id, id)
  }
  return { bytes, digest, addVersion }
}

it('reads the exact ordered V2 row domain, including private PDFs and service corrections', async () => {
  const { bytes, digest, addVersion } = await documentFixture()
  await f.db.batch([
    addVersion('a-document'),
    addVersion('b-private-document', 'org-b'),
    f.execute("INSERT INTO volunteer_document_acknowledgements VALUES('a-document','a',?,'a-acknowledgement',2)", owner.sessionId),
    f.execute("INSERT INTO volunteer_document_acknowledgements VALUES('b-private-document','b',?,'b-acknowledgement',2)", otherOwner.sessionId),
    f.execute("INSERT INTO volunteer_occurrences VALUES('shift','org-a','a1','ax','Sorting',120000,240000,3,'published')"),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','shift','sorting','Sorting',3)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','shift','sorting','person-org-a','ready','a',5)"),
    f.execute("INSERT INTO volunteer_assignments VALUES('service','org-a','shift','person-org-a','sorting','confirmed',1)"),
    f.execute("INSERT INTO volunteer_assignments VALUES('canceled','org-a','shift','person-org-a','sorting','canceled',2)"),
    f.execute("INSERT INTO volunteer_assignments VALUES('no-history','org-a','shift','person-org-a','sorting','canceled',3)"),
    f.execute("INSERT INTO volunteer_assignment_cancellations VALUES('org-a','canceled','a',?,'cancel-request','Volunteer canceled',26)", owner.sessionId),
    f.execute("INSERT INTO volunteer_attendance VALUES('org-a','service',60000,10860000)"),
    f.execute("INSERT INTO volunteer_presence_events VALUES('presence','org-a','canceled','no_show','Staff recorded','a',?,'presence-request',20)", owner.sessionId),
    f.execute("INSERT INTO volunteer_hours_submissions VALUES('hours','org-a','service',60000,10860000,0,'pending')"),
    f.execute("INSERT INTO volunteer_hours_decisions(rowid,id,organization_id,submission_id,reviewer_account_id,decision,approved_minutes,reason,created_at) VALUES(CAST(? AS INTEGER),'z-clarify','org-a','hours','a','clarify',NULL,'Confirm time',50)",
      '9007199254740996'),
    f.execute("INSERT INTO volunteer_hours_clarification_responses VALUES('response','org-a','hours','z-clarify','Confirmed','staff_recorded','a',?,'response-request',50)", owner.sessionId),
    f.execute("INSERT INTO volunteer_hours_decisions VALUES('y-approved','org-a','hours','a','approve',180,NULL,50)"),
    f.execute("INSERT INTO volunteer_correction_requests VALUES('request','org-a','service','Correct minutes','a',?,'correction-request',52)", owner.sessionId),
    f.execute("INSERT INTO volunteer_hours_decisions VALUES('a-adjusted','org-a','hours','a','adjust',165,'Reviewed',50)"),
    f.execute("UPDATE volunteer_hours_submissions SET state='approved' WHERE organization_id='org-a' AND id='hours'"),
    f.execute("INSERT INTO volunteer_correction_resolutions VALUES('resolution','org-a','request','a-adjusted',120000,10020000,'a',?,'resolution-request',54)", owner.sessionId),
    f.execute("INSERT INTO volunteer_audit_events VALUES('service-audit','org-a','service','a',?,'audit-request','attendance.check_out',50)", owner.sessionId),
  ])
  const pin = await capturePin()
  const expected = {
    programs: [['a1','org-a','A1',1,null], ['a2','org-a','A2',1,null]],
    locations: [['ax','org-a','AX',1,null], ['ay','org-a','AY',1,null]],
    volunteer_people: [['org-a','person-org-a','Fictional Volunteer',1]],
    volunteer_people_scopes: [['org-a','person-org-a','a1','ax']],
    volunteer_occurrences: [['org-a','shift','a1','ax','Sorting',120000,240000,3,'published']],
    volunteer_role_requirements: [['org-a','shift','sorting','Sorting',3]],
    volunteer_document_versions: [['a-document','org-a','person-org-a','a1','ax','a-document',1,'Fixture',
      btoa(String.fromCharCode(...bytes)),digest,'a',owner.sessionId,'a-document','a-document',1]],
    volunteer_document_acknowledgements: [['a-document','a',owner.sessionId,'a-acknowledgement',2]],
    volunteer_assignments: [['org-a','canceled','shift','person-org-a','sorting','canceled',2],
      ['org-a','service','shift','person-org-a','sorting','confirmed',1]],
    volunteer_assignment_cancellations: [['org-a','canceled','a',owner.sessionId,'cancel-request','Volunteer canceled',26]],
    volunteer_attendance: [['org-a','service',60000,10860000]],
    volunteer_presence_events: [['org-a','presence','canceled','no_show','Staff recorded','a',owner.sessionId,'presence-request',20]],
    volunteer_hours_submissions: [['org-a','hours','service',60000,10860000,0,'approved']],
    volunteer_hours_decisions: [['org-a','z-clarify','hours','a','clarify',null,'Confirm time',50],
      ['org-a','y-approved','hours','a','approve',180,null,50], ['org-a','a-adjusted','hours','a','adjust',165,'Reviewed',50]],
    volunteer_hours_clarification_responses: [['org-a','response','hours','z-clarify','Confirmed','staff_recorded','a',owner.sessionId,'response-request',50]],
    volunteer_correction_requests: [['org-a','request','service','Correct minutes','a',owner.sessionId,'correction-request',52]],
    volunteer_correction_resolutions: [['org-a','resolution','request','a-adjusted',120000,10020000,'a',owner.sessionId,'resolution-request',54]],
    volunteer_audit_events: [['org-a','service-audit','service','a',owner.sessionId,'audit-request','attendance.check_out',50]],
  }
  expect(recoverySchemas.get(recoveryFormat)?.map(spec => spec.name)).toEqual(Object.keys(expected))
  for (const [table, rows] of Object.entries(expected)) expect(await readCaptureTable(pin, table)).toEqual(rows)
  const history = await readRecoveryCapturePage(f.db, pin, 'volunteer_hours_decisions', null)
  expect(history.next?.key).toEqual(['9007199254740998'])
  if (!history.next) throw new Error('Missing history cursor')
  await expect(readRecoveryCapturePage(f.db, pin, 'volunteer_hours_decisions', {
    ...history.next, key: ['9223372036854775808'],
  })).rejects.toMatchObject({ code: 'invalid_input' })
  await requireCurrentRecoveryCapture(f.db, pin)
})

it('guards every continuation and empty end against concurrent corrections, crossed scope and revoked pins', async () => {
  await f.db.batch(Array.from({ length: 35 }, (_, index) =>
    f.execute('INSERT INTO programs(id,organization_id,name) VALUES(?,?,?)', `local-${String(index).padStart(2, '0')}`, 'org-a', 'Fixture')))
  const pin = await capturePin()
  const other = await capturePin(otherOwner, 'org-b')
  const first = await readRecoveryCapturePage(f.db, pin, 'programs', null)
  expect(first.rows.length).toBe(recoveryCapturePageRows)
  const cursor = first.next
  if (!cursor) throw new Error('Missing continuation')
  await expect(readRecoveryCapturePage(f.db, other, 'programs', cursor)).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(readRecoveryCapturePage(f.db, pin, 'locations', cursor)).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(readRecoveryCapturePage(f.db, pin, 'sessions', null)).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(readRecoveryCapturePage(f.db, { ...pin, organizationId: 'org-b' }, 'programs', null)).rejects.toMatchObject({ code: 'conflict' })
  await expect(readRecoveryCapturePage(f.db, { ...pin, ownerAccountId: 'b' }, 'programs', null)).rejects.toMatchObject({ code: 'conflict' })
  await expect(readRecoveryCapturePage(f.db, { ...pin, epoch: pin.epoch - 1 }, 'programs', null)).rejects.toMatchObject({ code: 'conflict' })
  await f.execute("UPDATE programs SET name='Other tenant updated' WHERE id='b1'").run()
  const second = await readRecoveryCapturePage(f.db, pin, 'programs', cursor)
  expect(second.rows[0][0]).toBe('local-14')
  const third = await readRecoveryCapturePage(f.db, pin, 'programs', second.next)
  expect(third.rows[0][0]).toBe('local-30')
  expect(third.rows.at(-1)?.[0]).toBe('local-34')
  expect(await readRecoveryCapturePage(f.db, pin, 'programs', third.next)).toMatchObject({ rows: [], next: null })
  const [page] = await Promise.allSettled([
    readRecoveryCapturePage(f.db, pin, 'programs', third.next),
    f.execute("UPDATE programs SET name='In scope mutation' WHERE id='a1'").run(),
  ])
  if (page.status === 'fulfilled') expect(page.value.rows).toEqual([])
  else expect(page.reason).toMatchObject({ code: 'conflict' })
  await expect(readRecoveryCapturePage(f.db, pin, 'programs', third.next)).rejects.toMatchObject({ code: 'conflict' })
  await expect(requireCurrentRecoveryCapture(f.db, pin)).rejects.toMatchObject({ code: 'conflict' })
  const current = await pinRecoveryCaptureEpoch(f.db, pin)
  if (!current) throw new Error('Missing fresh pin')
  await expect(readRecoveryCapturePage(f.db, current, 'programs', cursor)).rejects.toMatchObject({ code: 'invalid_input' })
  await revokeBackupSchedule(command(), 'org-a', pin.id)
  await expect(readRecoveryCapturePage(f.db, current, 'volunteer_document_versions', null)).rejects.toMatchObject({ code: 'conflict' })
  await expect(requireCurrentRecoveryCapture(f.db, current)).rejects.toMatchObject({ code: 'conflict' })
})

it('rejects missing PDF bytes and mismatched digests under otherwise valid grants', async () => {
  const { addVersion } = await documentFixture()
  await f.db.batch([
    addVersion('missing-blob', 'org-a', '?'),
    addVersion('mismatched-digest', 'org-b', 'unhex(?)', '0'.repeat(64)),
  ])
  await expect(readRecoveryCapturePage(f.db, await capturePin(), 'volunteer_document_versions', null)).rejects.toThrow('Missing or invalid recovery document')
  await expect(readRecoveryCapturePage(f.db, await capturePin(otherOwner, 'org-b'), 'volunteer_document_versions', null)).rejects.toThrow('integrity check')
})

it('splits large rows by SQL byte budget without losing adjacent 64-bit row identifiers', async () => {
  await documentFixture()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('shift','org-a','a1','ax','Sorting',120000,240000,3,'published')"),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','shift','sorting','Sorting',3)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','shift','sorting','person-org-a','ready','a',5)"),
    f.execute("INSERT INTO volunteer_assignments VALUES('service','org-a','shift','person-org-a','sorting','confirmed',1)"),
    f.execute("INSERT INTO volunteer_hours_submissions VALUES('hours','org-a','service',60000,10860000,0,'approved')"),
  ])
  const bigReason = 'x'.repeat(265000)
  const maxPdfLength = 262144
  const maxPdf = '%PDF-1.7\n'.padEnd(maxPdfLength - 5, 'x') + '%%EOF'
  const maxBytes = new TextEncoder().encode(maxPdf)
  const digest = toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', maxBytes)))
  await f.execute(`INSERT INTO volunteer_document_versions
    VALUES('max-pdf','org-a','person-org-a','a1','ax','max-pdf',1,'Fixture',unhex(?),?,'a',?,'max-pdf','max-pdf',1)`,
  toHex(maxBytes), digest, owner.sessionId).run()
  const firstRowId = 9007199254740996n
  const incoming = Array.from({ length: recoveryCapturePageRows }, (_, index) => `review-${index}`)
  for (let index = 0; index < incoming.length; index++) {
    await f.execute(`INSERT INTO volunteer_hours_decisions
      (rowid,id,organization_id,submission_id,reviewer_account_id,decision,approved_minutes,reason,created_at)
      VALUES(CAST(? AS INTEGER),?,'org-a','hours','a','approve',180,?,50)`,
    String(firstRowId + BigInt(index)), incoming[index], bigReason).run()
  }
  const pin = await capturePin()
  const first = await readRecoveryCapturePage(f.db, pin, 'volunteer_hours_decisions', null)
  expect(first.rows.length).toBeGreaterThan(0)
  expect(first.rows.length).toBeLessThan(recoveryCapturePageRows)
  expect(first.next?.key).toEqual([String(firstRowId + BigInt(first.rows.length - 1))])
  const second = await readRecoveryCapturePage(f.db, pin, 'volunteer_hours_decisions', first.next)
  expect([...first.rows, ...second.rows].map(values => values[1])).toEqual(incoming)
  expect(await readRecoveryCapturePage(f.db, pin, 'volunteer_hours_decisions', second.next)).toMatchObject({ rows: [], next: null })
  const documents = await readCaptureTable(pin, 'volunteer_document_versions')
  expect(documents).toHaveLength(1)
  expect(atob(documents[0][8] as string)).toBe(maxPdf)
  expect(documents[0][9]).toBe(digest)
  await requireCurrentRecoveryCapture(f.db, pin)
})
