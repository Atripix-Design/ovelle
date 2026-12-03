import { expect, it, vi } from 'vitest'
import type { SendEmail } from '@cloudflare/workers-types'
import productionWorker from '../../../src/cloudflare/worker-production'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { databaseFixture } from './database'

const origin = 'https://ovelle.org'
const scope = { programId: 'a1', locationId: 'ax' }

function samplePdf(comment: string) {
  const header = `%PDF-1.4\n% ${comment}\n`
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>\nendobj\n',
  ]
  const indexes = objects.map((_, index) => String(header.length + objects.slice(0, index).join('').length).padStart(10, '0'))
  const body = header + objects.join('')
  return btoa(body + 'xref\n0 4\n0000000000 65535 f \n' + indexes.map(index => index + ' 00000 n \n').join('') +
    `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`)
}

it('stores and acknowledges exact versions privately through the hosted native entry point', async () => {
  const { db, ctx, execute } = await databaseFixture()
  ctx.clock.now = Date.now
  const owner = await issueSession(ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  const coordinator = await issueSession(ctx, { accountId: 'd', method: 'passkey' }, 'desktop')
  const otherOwner = await issueSession(ctx, { accountId: 'b', method: 'passkey' }, 'desktop')
  await execute("INSERT INTO volunteer_people VALUES('synthetic-volunteer','org-a','Synthetic fixture',1)").run()
  await execute("INSERT INTO volunteer_people_scopes VALUES('org-a','synthetic-volunteer','a1','ax')").run()
  await execute("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind) VALUES('document-directory','md-a','org-a','program.read','organization')").run()
  await execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','people.read','a1','ax')").run()

  const env = {
    APP_ENV: 'production', DB: db, AUTH_EMAIL: { send: async () => ({ messageId: 'fixture' }) } as unknown as SendEmail,
    AUTH_ORIGIN: origin, AUTH_RP_ID: 'ovelle.org', AUTH_EMAIL_FROM: 'accounts@mail.ovelle.org',
    TURNSTILE_SITE_KEY: 'fixture-site', TURNSTILE_SECRET_KEY: 'fixture-secret',
    AUTH_ADMISSION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(29))).replaceAll('=', ''),
    ASSETS: { fetch: async () => new Response('asset') }, STORAGE: {}, R2_ACCOUNT_ID: 'fixture', R2_BUCKET_NAME: 'fixture',
  }
  function send(operation = '', body?: Record<string, unknown>, options: {
    token?: string; key?: string; org?: string; scope?: typeof scope; browser?: boolean
  } = {}) {
    const path = `/api/v1${options.browser ? '' : '/native'}/organizations/${options.org ?? 'org-a'}/volunteer-documents/synthetic-volunteer${operation}`
    const scoped = options.scope ?? scope
    const request = new Request(origin + path + (body ? '' : '?' + new URLSearchParams(scoped)), {
      method: body ? 'POST' : 'GET',
      headers: {
        'CF-Connecting-IP': '192.0.2.9',
        Authorization: `Bearer ${options.token ?? owner.token}`,
        ...(body ? { 'Content-Type': 'application/json', 'Idempotency-Key': options.key ?? 'test-document-upload-a' } : {}),
      },
      ...(body ? { body: JSON.stringify({ ...scoped, ...body }) } : {}),
    })
    Object.defineProperty(request, 'cf', { value: { colo: 'TST' } })
    return productionWorker.fetch(request as Parameters<typeof productionWorker.fetch>[0], env)
  }
  const privateTitle = 'Synthetic private title'
  const first = samplePdf('synthetic private payload')
  const upload = { title: privateTitle, data: first, replaces: null }
  const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
  try {
    expect((await send('', { ...upload, data: btoa('not a PDF') })).status).toBe(400)
    expect((await send('', { ...upload, data: samplePdf('x'.repeat(262_144)) })).status).toBe(400)
    expect(await execute('SELECT count(*) AS count FROM volunteer_document_versions').first('count')).toBe(0)
    expect((await send('', upload, { token: coordinator.token })).status).toBe(404)
    expect((await send('', upload, { browser: true })).status).toBe(404)

    const pending = await Promise.all([send('', upload), send('', upload)])
    expect(pending.map(result => result.status)).toEqual([201, 201])
    const { id } = await pending[0].json() as { id: string }
    expect(await pending[1].json()).toEqual({ id })
    const originalPDF = await send('/' + id)
    expect(originalPDF.headers.get('Cache-Control')).toBe('no-store')
    expect(await originalPDF.json()).toEqual({ data: first })
    expect((await send('/' + id, undefined, { token: coordinator.token })).status).toBe(404)
    expect((await send('/' + id, undefined, { scope: { ...scope, locationId: 'ay' } })).status).toBe(404)
    expect((await send('/' + id, undefined, { token: otherOwner.token, org: 'org-b', scope: { programId: 'b1', locationId: 'bx' } })).status).toBe(404)
    expect((await send('/' + id + '/acknowledge', {}, { token: coordinator.token })).status).toBe(404)

    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await send('/' + id + '/acknowledge', {})).status).toBe(200)
    }
    const second = samplePdf('synthetic adjusted version')
    const replacement = await send('', { ...upload, data: second, replaces: id }, { key: 'test-document-upload-b' })
    expect(replacement.status).toBe(201)
    const { id: secondId } = await replacement.json() as { id: string }
    expect(await (await send('/' + secondId)).json()).toEqual({ data: second })
    expect(await (await send('/' + id)).json()).toEqual({ data: first })
    expect(await (await send()).json()).toEqual({ versions: [
      expect.objectContaining({ id: secondId, documentId: id, number: 2, acknowledgementCount: 0, acknowledgedAt: null, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }),
      expect.objectContaining({ id, documentId: id, number: 1, acknowledgementCount: 1, acknowledgedAt: expect.any(Number) }),
    ] })
    expect((await execute('SELECT version_id, actor_account_id, request_id FROM volunteer_document_acknowledgements').all()).results)
      .toEqual([{ version_id: id, actor_account_id: 'a', request_id: expect.any(String) }])
    expect(await execute('SELECT count(*) AS count FROM volunteer_document_versions').first('count')).toBe(2)
    expect(logs.map(log => JSON.stringify(log.mock.calls)).join('')).not.toMatch(/Synthetic private title|synthetic private payload|synthetic-volunteer/)
    expect(logs.map(log => JSON.stringify(log.mock.calls)).join('')).not.toContain(first)
  } finally {
    for (const log of logs) log.mockRestore()
  }
})
