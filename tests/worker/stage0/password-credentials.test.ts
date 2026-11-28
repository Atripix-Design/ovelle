import { beforeEach, expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession, revokeSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { registerFirstPasswordCredential } from '../../../src/cloudflare/stage0/auth/password/credentials'

let f: Awaited<ReturnType<typeof databaseFixture>>
const record = 'R'.repeat(256)
beforeEach(async () => { f = await databaseFixture() })

it('stores only the verified session account and appends an audit event atomically', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  await registerFirstPasswordCredential(f.ctx, session.principal, 'setup_v1', record)
  expect(await f.execute('SELECT account_id,protocol,setup_id,registration_record FROM password_credential_records').all()).toMatchObject({ results: [{ account_id: 'd', protocol: 'opaque-v1', setup_id: 'setup_v1', registration_record: record }] })
  expect(await f.execute('SELECT account_id,session_id,action FROM password_credential_events').all()).toMatchObject({ results: [{ account_id: 'd', session_id: session.principal.sessionId, action: 'password.register' }] })
  expect(await f.execute('SELECT version FROM password_credential_active WHERE account_id=?', 'd').first('version')).toBe(1)
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, 'setup_v1', 'S'.repeat(256))).rejects.toMatchObject({ code: 'conflict' })
  expect(await f.execute('SELECT registration_record FROM password_credential_records WHERE account_id=?', 'd').first('registration_record')).toBe(record)
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_events').first('n')).toBe(1)
})

it('enforces live, recent authority and passkey step-up for privileged users', async () => {
  const admin = await issueSession(f.ctx, { accountId: 'a', method: 'password' }, 'browser')
  await expect(registerFirstPasswordCredential(f.ctx, { ...admin.principal, assurance: 'passkey', passkeyVerifiedAt: f.ctx.clock.now() }, 'setup_v1', record)).rejects.toMatchObject({ code: 'forbidden' })
  const strong = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')
  await expect(registerFirstPasswordCredential(f.ctx, { ...strong.principal, accountId: 'b' }, 'setup_v1', record)).rejects.toMatchObject({ code: 'unauthenticated' })
  await registerFirstPasswordCredential(f.ctx, strong.principal, 'setup_v1', record)
  const ordinary = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  await revokeSession(f.ctx, ordinary.principal, ordinary.principal.sessionId)
  await expect(registerFirstPasswordCredential(f.ctx, ordinary.principal, 'setup_v1', record)).rejects.toMatchObject({ code: 'unauthenticated' })
  const stale = await issueSession(f.ctx, { accountId: 'b', method: 'passkey' }, 'browser')
  f.advance(300_000)
  await expect(registerFirstPasswordCredential(f.ctx, stale.principal, 'setup_v1', record)).rejects.toMatchObject({ code: 'forbidden' })
})

it('rejects unverified accounts, malformed records and desktop transport without writes', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  for (const [setup, value] of [['', record], ['bad setup', record], ['setup_v1', 'short'], ['setup_v1', '!'.repeat(256)]]) {
    await expect(registerFirstPasswordCredential(f.ctx, session.principal, setup, value)).rejects.toMatchObject({ code: 'invalid_input' })
  }
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, undefined as never, record)).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, 'setup_v1', null as never)).rejects.toMatchObject({ code: 'invalid_input' })
  const native = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'desktop')
  await expect(registerFirstPasswordCredential(f.ctx, native.principal, 'setup_v1', record)).rejects.toMatchObject({ code: 'invalid_input' })
  await f.execute('UPDATE accounts SET email_verified_at=NULL WHERE id=?', 'd').run()
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, 'setup_v1', record)).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_records').first('n')).toBe(0)
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_events').first('n')).toBe(0)
})

it('allows only one concurrent first registration and one audit event', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  const outcomes = await Promise.allSettled([
    registerFirstPasswordCredential(f.ctx, session.principal, 'setup_v1', record),
    registerFirstPasswordCredential(f.ctx, session.principal, 'setup_v1', 'S'.repeat(256)),
  ])
  expect(outcomes.filter(value => value.status === 'fulfilled')).toHaveLength(1)
  expect(outcomes.filter(value => value.status === 'rejected')).toHaveLength(1)
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_records').first('n')).toBe(1)
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_events').first('n')).toBe(1)
})

it('makes credential and audit history immutable at the database boundary', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  await registerFirstPasswordCredential(f.ctx, session.principal, 'setup_v1', record)
  await expect(f.execute('UPDATE password_credential_records SET registration_record=?', 'S'.repeat(256)).run()).rejects.toThrow()
  await expect(f.execute('DELETE FROM password_credential_records').run()).rejects.toThrow()
  await expect(f.execute('DELETE FROM password_credential_active').run()).rejects.toThrow()
  await expect(f.execute('UPDATE password_credential_active SET version=3').run()).rejects.toThrow()
  await expect(f.execute('DELETE FROM password_credential_events').run()).rejects.toThrow()
})

it('cannot register after the account is disabled', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  await f.execute('UPDATE accounts SET disabled_at=? WHERE id=?', f.ctx.clock.now(), 'd').run()
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, 'setup_v1', record)).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_records').first('n')).toBe(0)
})
