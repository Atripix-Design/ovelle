import { beforeAll, beforeEach, expect, it } from 'vitest'
import {
  authorizeBackupSchedule, backupScheduleCapturePredicate, readBackupScheduleAuthorization, revokeBackupSchedule,
  type BackupScheduleAuthorization,
} from '../../../src/cloudflare/stage0/backup/schedule-authorization'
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
