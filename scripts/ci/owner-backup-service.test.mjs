import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runOwnerBackupService } from '../run-owner-backup-service.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ovelle-backup-service-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'writer.json')
  const profile = {
    workDirectory: join(dir, 'writer'), OVELLE_BACKUP_ORGANIZATION: 'fixture', OVELLE_BACKUP_OWNER: 'owner',
    OVELLE_BACKUP_PUBLIC_KEY_SHA256: '9'.repeat(64), OVELLE_BACKUP_CAPTURE_ORIGIN: 'https://fixture.invalid',
    OVELLE_BACKUP_CAPTURE_TOKEN: 'fixture_capture_value', OVELLE_BACKUP_R2_ACCOUNT_ID: 'a'.repeat(32),
    OVELLE_BACKUP_R2_BUCKET: 'ovelle-backup-fixture', OVELLE_BACKUP_R2_MANAGED_HOST: `pub-${'b'.repeat(32)}.r2.dev`,
    OVELLE_BACKUP_R2_ACCESS_KEY_ID: 'fixture_access', OVELLE_BACKUP_R2_SECRET_ACCESS_KEY: 'fixture_storage_value',
  }
  const write = value => writeFileSync(path, JSON.stringify(value), { mode: 0o600 })
  return { dir, path, profile, write }
}

test('backup service accepts only a private, explicitly hosted profile and never leaks runner errors', async t => {
  const { dir, path, profile, write } = fixture(t)
  const lines = []
  let calls = 0
  const base = { credentialDirectory: dir, log: line => lines.push(line), error: line => lines.push(line) }
  const run = async () => { calls++ }
  assert.equal(await runOwnerBackupService({ ...base, run }), 78)
  write({ ...profile, OVELLE_BACKUP_CAPTURE_TOKEN: undefined })
  assert.equal(await runOwnerBackupService({ ...base, run }), 78)
  write({ ...profile, NODE_OPTIONS: 'unapproved' })
  assert.equal(await runOwnerBackupService({ ...base, run }), 78)
  write(profile)
  chmodSync(path, 0o644)
  assert.equal(await runOwnerBackupService({ ...base, run }), 78)
  const alias = join(dir, 'alias.json')
  rmSync(path)
  writeFileSync(alias, JSON.stringify(profile), { mode: 0o600 })
  symlinkSync(alias, path)
  assert.equal(await runOwnerBackupService({ ...base, run }), 78)
  assert.equal(calls, 0)
  rmSync(path)
  write(profile)
  assert.equal(await runOwnerBackupService({ ...base, run: async (directory, day, options) => {
    assert.equal(directory, profile.workDirectory)
    assert.match(day, /^\d{4}-\d{2}-\d{2}$/)
    assert.equal(options.environment.OVELLE_BACKUP_CAPTURE_TOKEN, profile.OVELLE_BACKUP_CAPTURE_TOKEN)
    assert.equal(options.environment.workDirectory, undefined)
    throw new Error(profile.OVELLE_BACKUP_R2_SECRET_ACCESS_KEY)
  } }), 1)
  assert.equal(await runOwnerBackupService({ ...base, run: async () => {
    throw new Error('Backup capture service denied the request.')
  } }), 1)
  assert.equal(await runOwnerBackupService({ ...base, run }), 0)
  assert.equal(calls, 1)
  assert.ok(lines.some(line => line.includes('hosted capture service denied')))
  assert.ok(lines.some(line => line.includes('retained and verified')))
  assert.ok(lines.every(line => !line.includes(profile.OVELLE_BACKUP_CAPTURE_TOKEN) &&
    !line.includes(profile.OVELLE_BACKUP_R2_SECRET_ACCESS_KEY)))
})
