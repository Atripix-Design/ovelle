import { createStage0Backend } from '../../../src/cloudflare/stage0/backend'
import { browserSessionCookie } from '../../../src/cloudflare/stage0/auth/http'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { loadStage0Config } from '../../../src/cloudflare/stage0/config'
import type { RequestContext } from '../../../src/cloudflare/stage0/contracts'
import { runScheduledVolunteerEmail } from '../../../src/cloudflare/stage0/volunteer/placement-email-delivery'
import { browserTransport } from './browser-transport'

type Env = { DB: D1Database; ORIGIN: string; CONTROL: string }
const canonical = 'https://dev.ovelle.org'
const bindings = {
  APP_ENV: 'development', AUTH_ORIGIN: canonical, AUTH_RP_ID: 'dev.ovelle.org', AUTH_EMAIL_FROM: 'fixture@example.test',
  AUTH_ADMISSION_KEY: 'A'.repeat(43), TURNSTILE_SITE_KEY: 'fixture', TURNSTILE_SECRET_KEY: 'fixture',
}
let elapsed = 0
const clock = { now: () => Date.now() + elapsed }
const ids = { next: () => crypto.randomUUID() }
const email = { async send() { return { messageId: 'fixture' } } }

/** The authenticated fixtures run only in the isolated TLS browser harness. */
export default { async fetch(input: Request, env: Env) {
  const received = new URL(input.url)
  const backend = createStage0Backend(bindings, { db: env.DB, clock, ids, email, volunteerEmailAvailable: true, recognitionEmailAvailable: true })
  if (received.pathname === '/__fixture/staff' || received.pathname === '/__fixture/volunteer') {
    if (input.headers.get('X-Fixture-Control') !== env.CONTROL) return new Response(null, { status: 403 })
    const staff = received.pathname.endsWith('/staff')
    const ctx: RequestContext = {
      db: env.DB, config: loadStage0Config(bindings), clock, ids, requestId: ids.next(),
      mailer: { async send() { return { status: 'failed', retryable: false } } },
    }
    const session = await issueSession(ctx, { accountId: staff ? 'owner' : 'participant', method: staff ? 'passkey' : 'password' }, staff ? 'desktop' : 'browser')
    return staff ? Response.json({ secret: session.token }) : new Response(null, { status: 204, headers: { 'Set-Cookie': await browserSessionCookie(ctx, session) } })
  }
  if (received.pathname === '/__fixture/advance' && input.method === 'POST') {
    if (input.headers.get('X-Fixture-Control') !== env.CONTROL) return new Response(null, { status: 403 })
    elapsed += 3_600_000
    return new Response(null, { status: 204 })
  }
  if (received.pathname === '/__fixture/dispatch-email' && input.method === 'POST') {
    if (input.headers.get('X-Fixture-Control') !== env.CONTROL) return new Response(null, { status: 403 })
    await runScheduledVolunteerEmail({ ...bindings, DB: env.DB, AUTH_EMAIL: email, VOLUNTEER_EMAIL_ENABLED: 'true' }, 'development')
    return new Response(null, { status: 204 })
  }
  if (received.pathname === '/__fixture/native' && input.method === 'POST') {
    if (input.headers.get('X-Fixture-Control') !== env.CONTROL) return new Response(null, { status: 403 })
    const command = await input.json() as { route: string; secret: string; data: object }
    return backend.fetch(new Request(canonical + '/api/v1/native/organizations/food-bank/' + command.route, {
      method: 'POST', headers: { Authorization: `Bearer ${command.secret}`, 'Content-Type': 'application/json', 'Idempotency-Key': ids.next() },
      body: JSON.stringify(command.data),
    }), '192.0.2.1')
  }
  const transported = browserTransport(input, env.CONTROL)
  if (!transported || received.origin !== env.ORIGIN || !received.pathname.startsWith('/api/v1/')) return new Response(null, { status: 404 })
  const headers = new Headers(transported.headers)
  // Preserve the real browser origin check while translating the fixture's TLS port.
  if (headers.get('Origin') === env.ORIGIN) headers.set('Origin', canonical)
  return backend.fetch(new Request(canonical + received.pathname, new Request(transported, { headers })), '192.0.2.1')
} }
