import { beforeEach, expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession, revokeSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { beginPasswordRegistration, registerFirstPasswordCredential } from '../../../src/cloudflare/stage0/auth/password/credentials'

let f: Awaited<ReturnType<typeof databaseFixture>>
const record = 'R'.repeat(256)
beforeEach(async () => { f = await databaseFixture() })

it('binds registration to a single-use browser transaction and audits the account atomically', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  const transaction = await beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')
  const persisted = await f.execute('SELECT token_digest,binding_digest FROM password_registration_transactions').first<{ token_digest: string; binding_digest: string }>()
  expect(persisted?.token_digest).not.toContain(transaction.token)
  expect(persisted?.binding_digest).not.toContain(transaction.binding)
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, 'X'.repeat(43), record)).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, 'short')).rejects.toMatchObject({ code: 'invalid_input' })
  await registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, record)
  expect(await f.execute('SELECT account_id,protocol,setup_id,registration_record FROM password_credential_records').all()).toMatchObject({ results: [{ account_id: 'd', protocol: 'opaque-v1', setup_id: 'setup_v1', registration_record: record }] })
  expect(await f.execute('SELECT account_id,session_id,action FROM password_credential_events').all()).toMatchObject({ results: [{ account_id: 'd', session_id: session.principal.sessionId, action: 'password.register' }] })
  expect(await f.execute('SELECT version FROM password_credential_active WHERE account_id=?', 'd').first('version')).toBe(1)
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, record)).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')).rejects.toMatchObject({ code: 'conflict' })
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_events').first('n')).toBe(1)
})

it('enforces live, recent authority and passkey step-up for privileged users', async () => {
  const admin = await issueSession(f.ctx, { accountId: 'a', method: 'password' }, 'browser')
  await expect(beginPasswordRegistration(f.ctx, { ...admin.principal, assurance: 'passkey', passkeyVerifiedAt: f.ctx.clock.now() }, 'setup_v1')).rejects.toMatchObject({ code: 'forbidden' })
  const strong = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')
  await expect(beginPasswordRegistration(f.ctx, { ...strong.principal, accountId: 'b' }, 'setup_v1')).rejects.toMatchObject({ code: 'unauthenticated' })
  const transaction = await beginPasswordRegistration(f.ctx, strong.principal, 'setup_v1')
  const other = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')
  await expect(registerFirstPasswordCredential(f.ctx, other.principal, transaction.token, transaction.binding, record)).rejects.toMatchObject({ code: 'unauthenticated' })
  await revokeSession(f.ctx, strong.principal, strong.principal.sessionId)
  await expect(registerFirstPasswordCredential(f.ctx, strong.principal, transaction.token, transaction.binding, record)).rejects.toMatchObject({ code: 'unauthenticated' })
  const stale = await issueSession(f.ctx, { accountId: 'b', method: 'passkey' }, 'browser')
  const expiring = await beginPasswordRegistration(f.ctx, stale.principal, 'setup_v1')
  f.advance(300_000)
  await expect(registerFirstPasswordCredential(f.ctx, stale.principal, expiring.token, expiring.binding, record)).rejects.toMatchObject({ code: 'forbidden' })
})

it('rejects unverified accounts, invalid input and desktop transport without writes', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  for (const setup of ['', 'bad setup', undefined]) await expect(beginPasswordRegistration(f.ctx, session.principal, setup as never)).rejects.toMatchObject({ code: 'invalid_input' })
  const native = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'desktop')
  await expect(beginPasswordRegistration(f.ctx, native.principal, 'setup_v1')).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, undefined as never, 'X'.repeat(43), record)).rejects.toMatchObject({ code: 'invalid_input' })
  await f.execute('UPDATE accounts SET email_verified_at=NULL WHERE id=?', 'd').run()
  await expect(beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_records').first('n')).toBe(0)
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_events').first('n')).toBe(0)
})

it('allows only one concurrent completion and one audit event', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  const transaction = await beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')
  const outcomes = await Promise.allSettled([
    registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, record),
    registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, 'S'.repeat(256)),
  ])
  expect(outcomes.filter(value => value.status === 'fulfilled')).toHaveLength(1)
  expect(outcomes.filter(value => value.status === 'rejected')).toHaveLength(1)
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_records').first('n')).toBe(1)
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_events').first('n')).toBe(1)
})

it('does not let two separate ceremonies overwrite each other', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  const first = await beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')
  const second = await beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')
  await registerFirstPasswordCredential(f.ctx, session.principal, first.token, first.binding, record)
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, second.token, second.binding, 'S'.repeat(256))).rejects.toMatchObject({ code: 'conflict' })
  expect(await f.execute('SELECT registration_record FROM password_credential_records WHERE account_id=?', 'd').first('registration_record')).toBe(record)
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_events').first('n')).toBe(1)
})

it('keeps credential and audit history immutable and rejects disabled accounts', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  const transaction = await beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')
  await registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, record)
  await expect(f.execute('UPDATE password_credential_records SET registration_record=?', 'S'.repeat(256)).run()).rejects.toThrow()
  await expect(f.execute('DELETE FROM password_credential_records').run()).rejects.toThrow()
  await expect(f.execute('DELETE FROM password_credential_active').run()).rejects.toThrow()
  await expect(f.execute('UPDATE password_credential_active SET version=3').run()).rejects.toThrow()
  await expect(f.execute('DELETE FROM password_credential_events').run()).rejects.toThrow()
  await f.execute('UPDATE accounts SET disabled_at=? WHERE id=?', f.ctx.clock.now(), 'd').run()
  await expect(beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')).rejects.toMatchObject({ code: 'unauthenticated' })
})
