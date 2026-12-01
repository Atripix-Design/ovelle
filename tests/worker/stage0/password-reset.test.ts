import { beforeEach, expect, it } from 'vitest'
import { databaseFixture } from './database'
import { beginPasswordReset, confirmPasswordResetEmail, finishPasswordReset, proveResetCredential, startResetCredential } from '../../../src/cloudflare/stage0/auth/password/reset'
import { issueSession, resolveSession } from '../../../src/cloudflare/stage0/auth/sessions'
import type { SignupOpaqueServer } from '../../../src/cloudflare/stage0/auth/password/signup-credential'

let f: Awaited<ReturnType<typeof databaseFixture>>
const budget = new Uint8Array(32).fill(6), key = new Uint8Array(32).fill(7), setup = { id: 'fixture', secret: 'S'.repeat(171) }
const ip = '192.0.2.1', record = 'R'.repeat(256)
const server: SignupOpaqueServer = { createRegistrationResponse: () => ({ registrationResponse: 'G'.repeat(86) }),
  startLogin: () => ({ serverLoginState: 'T'.repeat(171), loginResponse: 'L'.repeat(427) }), finishLogin: () => ({ sessionKey: 'K'.repeat(86) }) }
beforeEach(async () => {
  f = await databaseFixture()
  for (const id of ['a', 'c', 'd']) {
    await f.execute("INSERT INTO password_credential_records(account_id,version,protocol,setup_id,registration_record,created_at) VALUES(?,1,'opaque-v1','fixture',?,?)", id, record, f.ctx.clock.now()).run()
    await f.execute('INSERT INTO password_credential_active(account_id,version) VALUES(?,1)', id).run()
  }
})
const contact = () => new URLSearchParams(new URL(f.ctx.sent.at(-1)!.url!).hash.slice(1)).get('token')!
async function verified() {
  const tx = await beginPasswordReset(f.ctx, { email: 'd@example.test', ip }, budget), secret = contact()
  await confirmPasswordResetEmail(f.ctx, { ...tx, contact: secret, ip }, budget)
  return tx
}
async function payload(tx: { token: string; binding: string }) {
  const proof = await proveResetCredential(f.ctx, { ...tx, record: 'Z'.repeat(256), request: 'Q'.repeat(128) }, setup, key, server)
  return { ...tx, record: 'Z'.repeat(256), ticket: proof.ticket, request: 'F'.repeat(86) }
}

it('proves a browser-bound email and password then atomically rotates the credential and revokes sessions', async () => {
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  const tx = await beginPasswordReset(f.ctx, { email: 'd@example.test', ip }, budget), secret = contact()
  expect(f.ctx.sent[0].url).toContain('&flow=password-reset')
  const row = JSON.stringify((await f.execute('SELECT * FROM password_reset_transactions').all()).results)
  for (const value of [tx.token, tx.binding, secret]) expect(row).not.toContain(value)
  await expect(confirmPasswordResetEmail(f.ctx, { ...tx, binding: 'X'.repeat(43), contact: secret, ip }, budget)).rejects.toMatchObject({ code: 'unauthenticated' })
  await confirmPasswordResetEmail(f.ctx, { ...tx, contact: secret, ip }, budget)
  expect(await startResetCredential(f.ctx, { ...tx, request: 'Q'.repeat(43) }, setup, server)).toEqual({ response: 'G'.repeat(86) })
  const body = await payload(tx)
  await expect(finishPasswordReset(f.ctx, { ...body, record }, setup, key, server)).rejects.toMatchObject({ code: 'unauthenticated' })
  await finishPasswordReset(f.ctx, body, setup, key, server)
  expect(await f.execute("SELECT version FROM password_credential_active WHERE account_id='d'").first('version')).toBe(2)
  expect(await f.execute("SELECT count(*) AS n FROM password_credential_records WHERE account_id='d'").first('n')).toBe(2)
  expect(await f.execute("SELECT count(*) AS n FROM password_reset_events WHERE account_id='d'").first('n')).toBe(1)
  await expect(resolveSession(f.ctx, session.token, 'browser')).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(finishPasswordReset(f.ctx, body, setup, key, server)).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(f.execute('DELETE FROM password_reset_events').run()).rejects.toThrow()
})

it('suppresses recovery mail for unknown, disabled, owner and admin accounts', async () => {
  await f.execute("UPDATE accounts SET disabled_at=? WHERE id='d'", f.ctx.clock.now()).run()
  for (const email of ['missing@example.test', 'a@example.test', 'c@example.test', 'd@example.test']) {
    const tx = await beginPasswordReset(f.ctx, { email, ip }, budget)
    expect(tx).toEqual({ token: expect.stringMatching(/^[\w-]{43}$/), binding: expect.stringMatching(/^[\w-]{43}$/) })
  }
  expect(f.ctx.sent).toHaveLength(0)
})

it('schedules eligible and suppressed mail without waiting for the provider response', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve }), background: Promise<unknown>[] = []
  const send = f.ctx.mailer.send
  f.ctx.mailer.send = async message => { await gate; return send(message) }
  const ctx = { ...f.ctx, defer: (work: Promise<unknown>) => background.push(work) }
  await beginPasswordReset(ctx, { email: 'd@example.test', ip }, budget)
  await beginPasswordReset(ctx, { email: 'missing@example.test', ip }, budget)
  expect(background).toHaveLength(2)
  expect(f.ctx.sent).toHaveLength(0)
  release(); await Promise.all(background)
  expect(f.ctx.sent).toHaveLength(1)
  expect(f.ctx.sent[0].to).toBe('d@example.test')
})

it('rejects a promotion to admin or a changed account epoch after proof', async () => {
  const tx = await verified(), body = await payload(tx)
  await f.execute("UPDATE organization_memberships SET preset='admin',version=version+1 WHERE id='md-a'").run()
  await expect(finishPasswordReset(f.ctx, body, setup, key, server)).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(await f.execute("SELECT version FROM password_credential_active WHERE account_id='d'").first('version')).toBe(1)
})

it('rejects account security changes, forged tickets and unproven replacement passwords', async () => {
  const tx = await verified(), body = await payload(tx)
  await expect(finishPasswordReset(f.ctx, { ...body, ticket: body.ticket.slice(0, -1) + (body.ticket.endsWith('A') ? 'B' : 'A') }, setup, key, server)).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(finishPasswordReset(f.ctx, body, setup, key, { ...server, finishLogin: () => { throw new Error('bad proof') } })).rejects.toMatchObject({ code: 'unauthenticated' })
  await f.execute("UPDATE accounts SET security_version=security_version+1 WHERE id='d'").run()
  await expect(finishPasswordReset(f.ctx, body, setup, key, server)).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(await f.execute("SELECT version FROM password_credential_active WHERE account_id='d'").first('version')).toBe(1)
  expect(await f.execute('SELECT count(*) AS n FROM password_reset_events').first('n')).toBe(0)
})

it('allows only one concurrent completion and prevents expired resets', async () => {
  const tx = await verified(), body = await payload(tx)
  const results = await Promise.allSettled([finishPasswordReset(f.ctx, body, setup, key, server), finishPasswordReset(f.ctx, body, setup, key, server)])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
  const next = await beginPasswordReset(f.ctx, { email: 'd@example.test', ip }, budget), secret = contact()
  f.advance(900_000)
  await expect(confirmPasswordResetEmail(f.ctx, { ...next, contact: secret, ip }, budget)).rejects.toMatchObject({ code: 'unauthenticated' })
})

it('accepts a desktop password-reset code and unlocks credential registration', async () => {
  const tx = await beginPasswordReset(f.ctx, { email: 'd@example.test', ip, delivery: 'code' }, budget)
  const message = f.ctx.sent.at(-1)!
  expect(message).toMatchObject({ kind: 'reset_code', code: /^[0-9]{6}$/ })
  expect(message).not.toHaveProperty('url')
  await confirmPasswordResetEmail(f.ctx, { ...tx, contact: message.code!, ip }, budget)
  expect(await startResetCredential(f.ctx, { ...tx, request: 'Q'.repeat(43) }, setup, server)).toEqual({ response: 'G'.repeat(86) })
})
