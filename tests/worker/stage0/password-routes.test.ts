import { beforeEach, expect, it } from 'vitest'
import { databaseFixture } from './database'
import { beginPrelogin } from '../../../src/cloudflare/stage0/auth/prelogin'
import { handlePasswordRequest, type PasswordHttpDependencies } from '../../../src/cloudflare/stage0/auth/password-routes'
import { resolveSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { getOrganization } from '../../../src/cloudflare/stage0/access/organizations'

let f: Awaited<ReturnType<typeof databaseFixture>>, deps: PasswordHttpDependencies, jar: Map<string, string>, action: string
const origin = 'http://localhost:4173', record = 'R'.repeat(256)
beforeEach(async () => {
  f = await databaseFixture(); jar = new Map(); action = 'password_signup'
  deps = { budgetKey: new Uint8Array(32).fill(6), ticketKey: new Uint8Array(32).fill(7), setup: { id: 'fixture', secret: 'S'.repeat(171) }, trustedIp: '192.0.2.1', turnstileSecret: 'fixture',
    server: { createRegistrationResponse: () => ({ registrationResponse: 'G'.repeat(86) }), startLogin: () => ({ serverLoginState: 'T'.repeat(171), loginResponse: 'L'.repeat(427) }), finishLogin: () => ({ sessionKey: 'K'.repeat(86) }) },
    turnstileFetch: async () => Response.json({ success: true, hostname: 'localhost', action, challenge_ts: new Date(f.ctx.clock.now()).toISOString() }),
  }
})
function request(path: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) {
  return new Request(new URL(path, origin), { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), headers: {
    Cookie: [...jar].map(([key, value]) => `${key}=${value}`).join('; '), ...(method === 'POST' ? { Origin: origin, 'Content-Type': 'application/json' } : {}), ...extra,
  } })
}
function remember(response: Response) {
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(';')[0], i = pair.indexOf('=')
    if (line.includes('Max-Age=0')) jar.delete(pair.slice(0, i)); else jar.set(pair.slice(0, i), pair.slice(i + 1))
  }
}
async function prelogin() {
  const result = await beginPrelogin(f.ctx, request('/api/v1/auth/prelogin'), deps.budgetKey)
  const pair = result.cookie.split(';')[0], i = pair.indexOf('='); jar.set(pair.slice(0, i), pair.slice(i + 1))
  return result.csrfToken
}
async function call(flow: string, operation: string, body: unknown, csrfToken: string) {
  const response = await handlePasswordRequest(f.ctx, request(`/api/v1/auth/password/${flow}/${operation}`, 'POST', body, { 'X-CSRF-Token': csrfToken }), deps)
  remember(response); return response
}
async function start(flow: 'signup' | 'login' | 'reset', body: object) {
  action = `password_${flow}`
  const response = await call(flow, 'start', { ...body, turnstileToken: 'fixture' }, await prelogin())
  expect(response.status).toBe(flow === 'login' ? 200 : 202)
  const payload = await response.json() as { csrfToken: string; response?: string; ticket?: string }
  expect(JSON.stringify(payload)).not.toContain(jar.get(`ovelle_local_password_${flow}`)!)
  return payload
}
const contact = () => new URLSearchParams(new URL(f.ctx.sent.at(-1)!.url!).hash.slice(1)).get('token')!

it('performs browser-bound signup, login and reset without putting selectors in JSON', async () => {
  const signup = await start('signup', { email: 'new@example.test', displayName: 'New Person' })
  const token = signup.csrfToken
  expect((await call('signup', 'confirm', { contact: contact() }, token)).status).toBe(204)
  expect((await call('signup', 'registration', { request: 'Q'.repeat(43) }, token)).status).toBe(200)
  const proof = await (await call('signup', 'proof', { record, request: 'Q'.repeat(128) }, token)).json() as { ticket: string }
  const finish = await call('signup', 'finish', { record, ticket: proof.ticket, request: 'F'.repeat(86), username:'new.person' }, token)
  expect(finish.status).toBe(200)
  expect(jar.has('ovelle_local_password_signup')).toBe(false)
  const session = jar.get('ovelle_local_session')!
  const principal = await resolveSession(f.ctx, session, 'browser')
  expect(principal.method).toBe('password')
  await expect(getOrganization(f.ctx, principal, 'org-a')).rejects.toMatchObject({ code: 'not_found' })
  await f.execute("INSERT INTO organization_memberships(id,organization_id,account_id,preset) VALUES('password-member','org-a',?,'coordinator')", principal.accountId).run()
  expect((await getOrganization(f.ctx, principal, 'org-a')).id).toBe('org-a')
  await expect(getOrganization(f.ctx, principal, 'org-b')).rejects.toMatchObject({ code: 'not_found' })
  await f.execute("INSERT INTO identity_connections(id,organization_id,protocol,provider,issuer,created_at) VALUES('fixture-sso','org-a','saml','enterprise_saml','https://idp.example.test',?)", f.ctx.clock.now()).run()
  await f.execute("UPDATE organizations SET required_connection_id='fixture-sso' WHERE id='org-a'").run()
  await expect(getOrganization(f.ctx, principal, 'org-a')).rejects.toMatchObject({ code: 'not_found' })
  const login = await start('login', { email: 'new.person', request: 'Q'.repeat(128) })
  expect((await call('login', 'finish', { ticket: login.ticket, request: 'F'.repeat(86) }, login.csrfToken)).status).toBe(200)
  const reset = await start('reset', { email: 'new@example.test' })
  expect((await call('reset', 'confirm', { contact: contact() }, reset.csrfToken)).status).toBe(204)
  expect((await call('reset', 'registration', { request: 'Q'.repeat(43) }, reset.csrfToken)).status).toBe(200)
  const resetProof = await (await call('reset', 'proof', { record: 'Z'.repeat(256), request: 'Q'.repeat(128) }, reset.csrfToken)).json() as { ticket: string }
  expect((await call('reset', 'finish', { record: 'Z'.repeat(256), ticket: resetProof.ticket, request: 'F'.repeat(86) }, reset.csrfToken)).status).toBe(204)
  await expect(resolveSession(f.ctx, session, 'browser')).rejects.toMatchObject({ code: 'unauthenticated' })
})

it('rejects wrong origin, CSRF, duplicate flow cookies and wrong Turnstile action', async () => {
  const pre = await prelogin()
  action = 'oidc_login'
  const body = { email: 'new@example.test', displayName: 'New', turnstileToken: 'fixture' }
  expect((await call('signup', 'start', body, pre)).status).toBe(403)
  action = 'password_signup'
  expect((await handlePasswordRequest(f.ctx, request('/api/v1/auth/password/signup/start', 'POST', body, { Origin: 'https://evil.example', 'X-CSRF-Token': pre }), deps)).status).toBe(403)
  const started = await call('signup', 'start', body, pre); expect(started.status).toBe(202)
  const csrf = (await started.json() as { csrfToken: string }).csrfToken
  expect((await call('signup', 'confirm', { contact: contact() }, 'wrong')).status).toBe(403)
  const duplicate = `${[...jar].map(([k, v]) => `${k}=${v}`).join('; ')}; ovelle_local_password_signup=${jar.get('ovelle_local_password_signup')}`
  expect((await handlePasswordRequest(f.ctx, request('/api/v1/auth/password/signup/confirm', 'POST', { contact: contact() }, { Cookie: duplicate, 'X-CSRF-Token': csrf }), deps)).status).toBe(401)
  expect((await call('signup', 'confirm', { contact: contact(), extra: 'x' }, csrf)).status).toBe(400)
})

it('reserves the operation budget before contacting Turnstile', async () => {
  const pre = await prelogin(), body = { email: 'new@example.test', displayName: 'New', turnstileToken: 'fixture' }
  let calls = 0
  deps.turnstileFetch = async () => { calls++; return Response.json({ success: false }) }
  for (let i = 0; i < 5; i++) expect((await call('signup', 'start', body, pre)).status).toBe(403)
  expect((await call('signup', 'start', body, pre)).status).toBe(429)
  expect(calls).toBe(5)
})

it('uses host-only secure, HTTP-only and strict flow cookies on hosted environments', async () => {
  const pre = await prelogin(); f.ctx.config.environment = 'development'
  // The prelogin cookie was created for the local namespace; create its hosted
  // counterpart before calling the adapter.
  const hosted = await beginPrelogin(f.ctx, request('/api/v1/auth/prelogin'), deps.budgetKey)
  const pair = hosted.cookie.split(';')[0], i = pair.indexOf('='); jar.set(pair.slice(0, i), pair.slice(i + 1))
  expect(pre).toBeTruthy()
  const response = await call('signup', 'start', { email: 'new@example.test', displayName: 'New', turnstileToken: 'fixture' }, hosted.csrfToken)
  const flow = response.headers.getSetCookie().find(line => line.startsWith('__Host-ovelle_password_signup='))!
  expect(flow).toContain('; Path=/; HttpOnly; Secure; SameSite=Strict;')
  expect(flow).not.toContain('Domain=')
})

it('emails a six-digit signup code and confirms it only in the originating transaction', async () => {
  const signup = await start('signup', { email: 'desktop@example.test', displayName: 'Desktop Person', delivery: 'code' })
  const message = f.ctx.sent.at(-1)!
  expect(message).toMatchObject({ kind: 'signup_code', to: 'desktop@example.test', code: /^[0-9]{6}$/ })
  expect(message).not.toHaveProperty('url')
  const browser = new Map(jar)
  const other = await start('signup', { email: 'other@example.test', displayName: 'Another Person' })
  expect((await call('signup', 'confirm', { contact: message.code }, other.csrfToken)).status).toBe(401)
  jar = browser
  expect((await call('signup', 'confirm', { contact: message.code }, signup.csrfToken)).status).toBe(204)
  expect((await call('signup', 'confirm', { contact: message.code }, signup.csrfToken)).status).toBe(401)
  expect(jar.has('ovelle_local_session')).toBe(false)
})

it('caps attempts at five per signup code even across different trusted IPs', async () => {
  const signup = await start('signup', { email: 'desktop@example.test', displayName: 'Desktop Person', delivery: 'code' })
  const issued = f.ctx.sent.at(-1)!.code
  const incorrect = issued === '000000' ? '000001' : '000000'
  for (let attempt = 1; attempt <= 5; attempt++) {
    deps.trustedIp = `192.0.2.${attempt}`
    expect((await call('signup', 'confirm', { contact: incorrect }, signup.csrfToken)).status).toBe(401)
  }
  deps.trustedIp = '192.0.2.6'
  expect((await call('signup', 'confirm', { contact: issued }, signup.csrfToken)).status).toBe(429)
})
