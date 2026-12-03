import { beforeEach, expect, it } from 'vitest'
import { databaseFixture } from './database'
import { beginPasswordSignup, confirmPasswordSignupEmail } from '../../../src/cloudflare/stage0/auth/password/signup'
import { finishPasswordSignup, proveSignupCredential, startSignupCredential, type SignupOpaqueServer } from '../../../src/cloudflare/stage0/auth/password/signup-credential'
import { resolveSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { startPasswordLogin } from '../../../src/cloudflare/stage0/auth/password/login'
import { deriveAuthBudgets } from '../../../src/cloudflare/stage0/auth/budgets'

let f: Awaited<ReturnType<typeof databaseFixture>>
const key = new Uint8Array(32).fill(6)
const input = { email: 'new@example.test', displayName: 'New Person', ip: '192.0.2.1' }
const setup = { id: 'fixture', secret: 'S'.repeat(171) }, ticketKey = new Uint8Array(32).fill(7), record = 'R'.repeat(256)
const server: SignupOpaqueServer = {
  createRegistrationResponse: () => ({ registrationResponse: 'G'.repeat(86) }),
  startLogin: () => ({ serverLoginState: 'T'.repeat(171), loginResponse: 'L'.repeat(427) }),
  finishLogin: () => ({ sessionKey: 'K'.repeat(86) }),
}
beforeEach(async () => { f = await databaseFixture() })
const contact = () => new URLSearchParams(new URL(f.ctx.sent.at(-1)!.url!).hash.slice(1)).get('token')!

it('verifies an email only in the initiating browser without creating an account or session', async () => {
  const signup = await beginPasswordSignup(f.ctx, input, key), secret = contact()
  const row = JSON.stringify((await f.execute('SELECT * FROM password_signup_transactions').all()).results)
  for (const value of [signup.token, signup.binding, secret]) expect(row).not.toContain(value)
  expect(f.ctx.sent[0].url).toContain('&flow=password')
  await expect(confirmPasswordSignupEmail(f.ctx, { ...signup, contact: secret, binding: 'X'.repeat(43), ip: input.ip }, key)).rejects.toMatchObject({ code: 'unauthenticated' })
  await confirmPasswordSignupEmail(f.ctx, { ...signup, contact: secret, ip: input.ip }, key)
  expect(await f.execute('SELECT verified_at FROM password_signup_transactions').first('verified_at')).toBe(f.ctx.clock.now())
  expect(await f.execute('SELECT count(*) AS n FROM accounts').first('n')).toBe(4)
  expect(await f.execute('SELECT count(*) AS n FROM sessions').first('n')).toBe(0)
  await expect(confirmPasswordSignupEmail(f.ctx, { ...signup, contact: secret, ip: input.ip }, key)).rejects.toMatchObject({ code: 'unauthenticated' })
})

it('suppresses mail to existing accounts without revealing it in the result', async () => {
  const signup = await beginPasswordSignup(f.ctx, { ...input, email: 'a@example.test' }, key)
  expect(signup).toEqual({ token: expect.stringMatching(/^[\w-]{43}$/), binding: expect.stringMatching(/^[\w-]{43}$/) })
  expect(f.ctx.sent).toHaveLength(0)
  await expect(confirmPasswordSignupEmail(f.ctx, { ...signup, contact: 'X'.repeat(43), ip: input.ip }, key)).rejects.toMatchObject({ code: 'unauthenticated' })
})

it('does not wait for mail delivery before returning when the server provides a request lifetime', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve }), background: Promise<unknown>[] = []
  const send = f.ctx.mailer.send
  f.ctx.mailer.send = async message => { await gate; return send(message) }
  const ctx = { ...f.ctx, defer: (work: Promise<unknown>) => background.push(work) }
  await beginPasswordSignup(ctx, input, key)
  await beginPasswordSignup(ctx, { ...input, email: 'a@example.test' }, key)
  expect(background).toHaveLength(2)
  expect(f.ctx.sent).toHaveLength(0)
  release(); await Promise.all(background)
  expect(f.ctx.sent).toHaveLength(1)
  expect(f.ctx.sent[0].to).toBe(input.email)
})

it('consumes a confirmation at most once under concurrent requests', async () => {
  const signup = await beginPasswordSignup(f.ctx, input, key), secret = contact()
  const outcomes = await Promise.allSettled([
    confirmPasswordSignupEmail(f.ctx, { ...signup, contact: secret, ip: input.ip }, key),
    confirmPasswordSignupEmail(f.ctx, { ...signup, contact: secret, ip: input.ip }, key),
  ])
  expect(outcomes.filter(value => value.status === 'fulfilled')).toHaveLength(1)
  expect(outcomes.filter(value => value.status === 'rejected')).toHaveLength(1)
})

it('rejects expired email proof and a competing account claim', async () => {
  const expired = await beginPasswordSignup(f.ctx, input, key), old = contact()
  f.advance(900_000)
  await expect(confirmPasswordSignupEmail(f.ctx, { ...expired, contact: old, ip: input.ip }, key)).rejects.toMatchObject({ code: 'unauthenticated' })
  const current = await beginPasswordSignup(f.ctx, input, key), secret = contact()
  await f.execute('INSERT INTO accounts(id,email,display_name,created_at) VALUES(?,?,?,?)', 'other', input.email, 'Other', f.ctx.clock.now()).run()
  await expect(confirmPasswordSignupEmail(f.ctx, { ...current, contact: secret, ip: input.ip }, key)).rejects.toMatchObject({ code: 'conflict' })
  expect(await f.execute('SELECT verified_at FROM password_signup_transactions WHERE email=? ORDER BY created_at DESC LIMIT 1', input.email).first('verified_at')).toBeNull()
})

it('requires email proof and atomically issues exactly one account and password session', async () => {
  const signup = await beginPasswordSignup(f.ctx, input, key), secret = contact()
  await expect(startSignupCredential(f.ctx, { ...signup, request: 'Q'.repeat(43) }, setup, server)).rejects.toMatchObject({ code: 'unauthenticated' })
  await confirmPasswordSignupEmail(f.ctx, { ...signup, contact: secret, ip: input.ip }, key)
  expect(await startSignupCredential(f.ctx, { ...signup, request: 'Q'.repeat(43) }, setup, server)).toEqual({ response: 'G'.repeat(86) })
  const proof = await proveSignupCredential(f.ctx, { ...signup, record, request: 'Q'.repeat(128) }, setup, ticketKey, server)
  const payload = { ...signup, record, ticket: proof.ticket, request: 'F'.repeat(86) }
  await expect(finishPasswordSignup(f.ctx, { ...payload, record: 'Z'.repeat(256) }, setup, ticketKey, server)).rejects.toMatchObject({ code: 'unauthenticated' })
  const results = await Promise.allSettled([finishPasswordSignup(f.ctx, payload, setup, ticketKey, server), finishPasswordSignup(f.ctx, payload, setup, ticketKey, server)])
  const completed = results.filter(result => result.status === 'fulfilled')
  expect(completed).toHaveLength(1)
  expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
  if (completed[0].status !== 'fulfilled') throw new Error('Missing session')
  const principal = await resolveSession(f.ctx, completed[0].value.token, 'browser')
  expect(principal).toMatchObject({ method: 'password', assurance: 'authenticated' })
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_records WHERE account_id=?', principal.accountId).first('n')).toBe(1)
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_events WHERE account_id=?', principal.accountId).first('n')).toBe(1)
  expect(await f.execute('SELECT count(*) AS n FROM organization_memberships WHERE account_id=?', principal.accountId).first('n')).toBe(0)
})

it('rejects an account claim made after email and password proof', async () => {
  const signup = await beginPasswordSignup(f.ctx, input, key), secret = contact()
  await confirmPasswordSignupEmail(f.ctx, { ...signup, contact: secret, ip: input.ip }, key)
  const proof = await proveSignupCredential(f.ctx, { ...signup, record, request: 'Q'.repeat(128) }, setup, ticketKey, server)
  await f.execute('INSERT INTO accounts(id,email,display_name,created_at) VALUES(?,?,?,?)', 'other', input.email, 'Other', f.ctx.clock.now()).run()
  await expect(finishPasswordSignup(f.ctx, { ...signup, record, ticket: proof.ticket, request: 'F'.repeat(86) }, setup, ticketKey, server)).rejects.toMatchObject({ code: 'conflict' })
  expect(await f.execute('SELECT count(*) AS n FROM password_credential_records').first('n')).toBe(0)
  expect(await f.execute('SELECT count(*) AS n FROM sessions').first('n')).toBe(0)
})

it('claims a username atomically and resolves username and email to the same password identity',async()=>{
  const signup=await beginPasswordSignup(f.ctx,input,key)
  await confirmPasswordSignupEmail(f.ctx,{...signup,contact:contact(),ip:input.ip},key)
  const proof=await proveSignupCredential(f.ctx,{...signup,record,request:'Q'.repeat(128)},setup,ticketKey,server)
  const created=await finishPasswordSignup(f.ctx,{...signup,record,ticket:proof.ticket,request:'F'.repeat(86),username:'New.User'},setup,ticketKey,server)
  expect(await f.execute('SELECT username FROM account_usernames WHERE account_id=?',created.principal.accountId).first('username')).toBe('new.user')
  const seen:string[]=[]
  const loginServer:SignupOpaqueServer={...server,startLogin:args=>{seen.push(args.userIdentifier);return server.startLogin(args)}}
  for(const email of ['new.user','new@example.test'])await startPasswordLogin(f.ctx,{email,request:'Q'.repeat(128),ip:input.ip},setup,ticketKey,key,loginServer)
  expect(seen).toEqual([created.principal.accountId,created.principal.accountId])
  const [pair]=await deriveAuthBudgets({email:'new@example.test',ip:input.ip},key,'challenge')
  expect(await f.execute('SELECT used FROM auth_limits WHERE id=?',pair.id).first('used')).toBe(2)
  await expect(f.execute('UPDATE account_usernames SET username=? WHERE account_id=?','changed',created.principal.accountId).run()).rejects.toThrow()
})

it('rolls back account creation when a username is already claimed',async()=>{
  await f.execute('INSERT INTO account_usernames VALUES(?,?,?)','a','already.used',f.ctx.clock.now()).run()
  const signup=await beginPasswordSignup(f.ctx,input,key)
  await confirmPasswordSignupEmail(f.ctx,{...signup,contact:contact(),ip:input.ip},key)
  const proof=await proveSignupCredential(f.ctx,{...signup,record,request:'Q'.repeat(128)},setup,ticketKey,server)
  const payload={...signup,record,ticket:proof.ticket,request:'F'.repeat(86)}
  await expect(finishPasswordSignup(f.ctx,{...payload,username:'Already.Used'},setup,ticketKey,server)).rejects.toThrow()
  expect(await f.execute('SELECT count(*) AS n FROM accounts WHERE email=?',input.email).first('n')).toBe(0)
  expect(await f.execute('SELECT consumed_at FROM password_signup_transactions WHERE email=?',input.email).first('consumed_at')).toBeNull()
  expect((await finishPasswordSignup(f.ctx,{...payload,username:'available.user'},setup,ticketKey,server)).principal.method).toBe('password')
})
