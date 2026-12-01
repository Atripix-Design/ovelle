import { beforeEach, expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession, revokeSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { beginPasswordRegistration, registerFirstPasswordCredential } from '../../../src/cloudflare/stage0/auth/password/credentials'
import { finishRegistrationProof, startRegistrationProof, type OpaqueServer } from '../../../src/cloudflare/stage0/auth/password/proof'
import type { Principal } from '../../../src/cloudflare/stage0/contracts'

let f: Awaited<ReturnType<typeof databaseFixture>>
const record = 'R'.repeat(256)
const setup = { id: 'setup_v1', secret: 'S'.repeat(171) }, key = new Uint8Array(32).fill(7)
const server: OpaqueServer = { startLogin: () => ({ serverLoginState: 'T'.repeat(171), loginResponse: 'L'.repeat(427) }), finishLogin: () => ({ sessionKey: 'K'.repeat(86) }) }
async function proofFor(principal: Principal, transaction: { token: string; binding: string }, value = record) {
  const start = await startRegistrationProof(f.ctx, principal, transaction.token, transaction.binding, value, 'Q'.repeat(128), setup, key, server)
  return finishRegistrationProof(f.ctx, principal, transaction.token, transaction.binding, value, start.ticket, 'F'.repeat(86), setup, key, server)
}
beforeEach(async () => { f = await databaseFixture() })

it('binds registration to a single-use browser transaction and audits the account atomically', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  const transaction = await beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')
  const proof = await proofFor(session.principal, transaction)
  const persisted = await f.execute('SELECT token_digest,binding_digest FROM password_registration_transactions').first<{ token_digest: string; binding_digest: string }>()
  expect(persisted?.token_digest).not.toContain(transaction.token)
  expect(persisted?.binding_digest).not.toContain(transaction.binding)
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, 'X'.repeat(43), record, proof)).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, 'short', proof)).rejects.toMatchObject({ code: 'invalid_input' })
  await registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, record, proof)
  expect(await f.execute('SELECT account_id,protocol,setup_id,registration_record FROM password_credential_records').all()).toMatchObject({ results: [{ account_id: 'd', protocol: 'opaque-v1', setup_id: 'setup_v1', registration_record: record }] })
  expect(await f.execute('SELECT account_id,session_id,action FROM password_credential_events').all()).toMatchObject({ results: [{ account_id: 'd', session_id: session.principal.sessionId, action: 'password.register' }] })
  expect(await f.execute('SELECT version FROM password_credential_active WHERE account_id=?', 'd').first('version')).toBe(1)
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, record, proof)).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')).rejects.toMatchObject({ code: 'conflict' })
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_events').first('n')).toBe(1)
})

it('enforces live, recent authority and passkey step-up for privileged users', async () => {
  const admin = await issueSession(f.ctx, { accountId: 'a', method: 'password' }, 'browser')
  await expect(beginPasswordRegistration(f.ctx, { ...admin.principal, assurance: 'passkey', passkeyVerifiedAt: f.ctx.clock.now() }, 'setup_v1')).rejects.toMatchObject({ code: 'forbidden' })
  const strong = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')
  await expect(beginPasswordRegistration(f.ctx, { ...strong.principal, accountId: 'b' }, 'setup_v1')).rejects.toMatchObject({ code: 'unauthenticated' })
  const transaction = await beginPasswordRegistration(f.ctx, strong.principal, 'setup_v1')
  const proof = await proofFor(strong.principal, transaction)
  const other = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')
  await expect(registerFirstPasswordCredential(f.ctx, other.principal, transaction.token, transaction.binding, record, proof)).rejects.toMatchObject({ code: 'unauthenticated' })
  await revokeSession(f.ctx, strong.principal, strong.principal.sessionId)
  await expect(registerFirstPasswordCredential(f.ctx, strong.principal, transaction.token, transaction.binding, record, proof)).rejects.toMatchObject({ code: 'unauthenticated' })
  const stale = await issueSession(f.ctx, { accountId: 'b', method: 'passkey' }, 'browser')
  const expiring = await beginPasswordRegistration(f.ctx, stale.principal, 'setup_v1')
  const expiredProof = await proofFor(stale.principal, expiring)
  f.advance(300_000)
  await expect(registerFirstPasswordCredential(f.ctx, stale.principal, expiring.token, expiring.binding, record, expiredProof)).rejects.toMatchObject({ code: 'forbidden' })
})

it('rejects unverified accounts, invalid input and desktop transport without writes', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  for (const setup of ['', 'bad setup', undefined]) await expect(beginPasswordRegistration(f.ctx, session.principal, setup as never)).rejects.toMatchObject({ code: 'invalid_input' })
  const native = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'desktop')
  await expect(beginPasswordRegistration(f.ctx, native.principal, 'setup_v1')).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, undefined as never, 'X'.repeat(43), record, {} as never)).rejects.toMatchObject({ code: 'invalid_input' })
  await f.execute('UPDATE accounts SET email_verified_at=NULL WHERE id=?', 'd').run()
  await expect(beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_records').first('n')).toBe(0)
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_events').first('n')).toBe(0)
})

it('allows only one concurrent completion and one audit event', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  const transaction = await beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')
  const proof = await proofFor(session.principal, transaction)
  const outcomes = await Promise.allSettled([
    registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, record, proof),
    registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, record, proof),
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
  const firstProof = await proofFor(session.principal, first)
  const secondProof = await proofFor(session.principal, second, 'S'.repeat(256))
  await registerFirstPasswordCredential(f.ctx, session.principal, first.token, first.binding, record, firstProof)
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, second.token, second.binding, 'S'.repeat(256), secondProof)).rejects.toMatchObject({ code: 'conflict' })
  expect(await f.execute('SELECT registration_record FROM password_credential_records WHERE account_id=?', 'd').first('registration_record')).toBe(record)
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_events').first('n')).toBe(1)
})

it('keeps credential and audit history immutable and rejects disabled accounts', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  const transaction = await beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')
  const proof = await proofFor(session.principal, transaction)
  await registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, record, proof)
  await expect(f.execute('UPDATE password_credential_records SET registration_record=?', 'S'.repeat(256)).run()).rejects.toThrow()
  await expect(f.execute('DELETE FROM password_credential_records').run()).rejects.toThrow()
  await expect(f.execute('DELETE FROM password_credential_active').run()).rejects.toThrow()
  await expect(f.execute('UPDATE password_credential_active SET version=3').run()).rejects.toThrow()
  await expect(f.execute('DELETE FROM password_credential_events').run()).rejects.toThrow()
  await f.execute('UPDATE accounts SET disabled_at=? WHERE id=?', f.ctx.clock.now(), 'd').run()
  await expect(beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')).rejects.toMatchObject({ code: 'unauthenticated' })
})

it('rejects forged, altered and differently bound OPAQUE proof tickets', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  const transaction = await beginPasswordRegistration(f.ctx, session.principal, 'setup_v1')
  const started = await startRegistrationProof(f.ctx, session.principal, transaction.token, transaction.binding, record, 'Q'.repeat(128), setup, key, server)
  const finish = (ticket: string, value = record, opaque = server) => finishRegistrationProof(f.ctx, session.principal, transaction.token, transaction.binding, value, ticket, 'F'.repeat(86), setup, key, opaque)
  const changed = started.ticket.slice(0, -1) + (started.ticket.endsWith('A') ? 'B' : 'A')
  await expect(finish(changed)).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(finish(started.ticket, 'S'.repeat(256))).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(finishRegistrationProof(f.ctx, session.principal, transaction.token, transaction.binding, record, started.ticket, 'F'.repeat(86), { ...setup, secret: 'Z'.repeat(171) }, key, server)).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(finishRegistrationProof(f.ctx, session.principal, transaction.token, transaction.binding, record, started.ticket, 'F'.repeat(86), setup, new Uint8Array(32).fill(8), server)).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(finishRegistrationProof(f.ctx, { ...session.principal, sessionId: 'other' }, transaction.token, transaction.binding, record, started.ticket, 'F'.repeat(86), setup, key, server)).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(finish(started.ticket, record, { ...server, finishLogin: () => { throw new Error('invalid proof') } })).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(registerFirstPasswordCredential(f.ctx, session.principal, transaction.token, transaction.binding, record, {} as never)).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_records').first('n')).toBe(0)
})
