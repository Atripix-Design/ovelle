import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { D1Database } from '@cloudflare/workers-types'
import type { RequestContext } from '../../../../src/cloudflare/stage0/contracts'
import { issueSession } from '../../../../src/cloudflare/stage0/auth/sessions'
import { handleOrganizationRequest } from '../../../../src/cloudflare/stage0/access/routes'
import { handleStaffAccessRequest } from '../../../../src/cloudflare/stage0/staff/access-routes'
import { openLocalDatabase } from './local-database'

/** The guest runtime is a separate on-device authority. Its synthetic identity is
 * never sent over the network or accepted by the hosted service. The renderer
 * cannot select its database, SQL, transport, credentials, or request origin. */
export async function openGuestRuntime(databasePath: string, migrationsPath: string) {
  const db = openLocalDatabase(databasePath)
  try {
    const files = (await readdir(migrationsPath)).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort()
    if (files.length === 0) throw new Error('Local workspace migrations are unavailable')
    db.migrate(await Promise.all(files.map(async name => ({ name, sql: await readFile(join(migrationsPath, name), 'utf8') }))))
    const now = Date.now()
    await db.prepare("INSERT OR IGNORE INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES('local-guest','guest@local.invalid','Guest',?,?)").bind(now, now).run()
    const ctx: RequestContext = {
      db: db as unknown as D1Database,
      config: { environment: 'local', origin: 'https://dev.ovelle.org', rpId: 'dev.ovelle.org', emailFrom: 'guest@local.invalid', enabled: false, passwordDecision: 'pending' },
      clock: { now: Date.now }, ids: { next: randomUUID }, requestId: randomUUID(),
      mailer: { async send() { return { status: 'failed', retryable: false } } },
    }
    const session = await issueSession(ctx, { accountId: 'local-guest', method: 'passkey' }, 'desktop')
    const expiresAt = now + 12 * 60 * 60 * 1000
    async function fetchLocal(input: string | URL | Request, init?: RequestInit): Promise<Response> {
      const request = new Request(input, init)
      const url = new URL(request.url)
      if (url.origin !== ctx.config.origin || !url.pathname.startsWith('/api/v1/native/')) throw new Error('Invalid local workflow request')
      url.pathname = '/api/v1/' + url.pathname.slice('/api/v1/native/'.length)
      const canonical = new Request(url, request)
      const requestContext = { ...ctx, requestId: randomUUID() }
      if (/^\/api\/v1\/organizations\/[^/]+\/memberships\/[^/]+\/volunteer-grants$/.test(url.pathname)) {
        return handleStaffAccessRequest(requestContext, canonical, 'desktop')
      }
      return handleOrganizationRequest(requestContext, canonical, 'desktop')
    }
    return { fetch: fetchLocal, session: { token: session.token, expiresAt }, close: () => db.close() }
  } catch (error) {
    db.close()
    throw error
  }
}
