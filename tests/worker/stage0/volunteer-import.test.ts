import { expect, it } from 'vitest'
import type { SendEmail } from '@cloudflare/workers-types'
import productionWorker from '../../../src/cloudflare/worker-production'
import { handleOrganizationRequest } from '../../../src/cloudflare/stage0/access/routes'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { databaseFixture } from './database'

const csv = '\uFEFFdisplay_name\r\n"Ng, Sky"\r\nHarper Vale\r\nMilo Pine\r\n'
const sampleScope = { programId: 'a1', locationId: 'ax' }
type Preview = {
  rows: { line: number; displayName: string }[]
  issues: { line: number; message: string }[]
  previewDigest: string | null
  completed: { id: string; importedCount: number } | null
}

async function fixtureForImports() {
  const fixture = await databaseFixture()
  const owner = await issueSession(fixture.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  const coordinator = await issueSession(fixture.ctx, { accountId: 'd', method: 'passkey' }, 'desktop')
  const { execute } = fixture
  await execute("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind) VALUES('import-read','md-a','org-a','program.read','organization')").run()
  await execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','people.read','a1','ax')").run()
  await execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','people.create','a1','ax')").run()
  function request(operation: string, body: Record<string, unknown>, options: {
    token?: string
    transport?: 'desktop' | 'browser'
    key?: string
    organization?: string
  } = {}) {
    const headers = {
      Authorization: 'Bearer ' + (options.token ?? owner.token),
      'Content-Type': 'application/json',
      'Idempotency-Key': options.key ?? 'volunteer-import-one',
    }
    const url = fixture.ctx.config.origin + '/api/v1/organizations/' + (options.organization ?? 'org-a') + '/volunteer-imports/' + operation
    return handleOrganizationRequest(fixture.ctx, new Request(url, {
      method: 'POST', headers, body: JSON.stringify({ ...sampleScope, ...body }),
    }), options.transport ?? 'desktop')
  }
  function count(table: 'volunteer_people' | 'volunteer_people_events' | 'volunteer_import_batches') {
    return execute(`SELECT COUNT(*) AS count FROM ${table}`).first<number>('count')
  }
  return { request, count, execute, token: coordinator.token }
}

it('previews without writes and commits three scoped people and audit events only once', async () => {
  const { request, count, execute, token } = await fixtureForImports()
  const response = await request('preview', { csv }, { token })
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  const review = await response.json() as Preview
  expect(review.rows).toEqual([
    { line: 2, displayName: 'Ng, Sky' },
    { line: 3, displayName: 'Harper Vale' },
    { line: 4, displayName: 'Milo Pine' },
  ])
  expect(review.issues).toEqual([])
  expect(review.previewDigest).toMatch(/^[a-f0-9]{64}$/)
  expect(await count('volunteer_people')).toBe(0)
  expect(await count('volunteer_people_events')).toBe(0)
  expect(await count('volunteer_import_batches')).toBe(0)

  const body = { csv, previewDigest: review.previewDigest }
  expect((await request('commit', { ...body, csv: csv.replace('Milo Pine', 'Milo Test') }, { token })).status).toBe(400)
  expect((await request('commit', { ...body, csv: csv.replace('Milo Pine', 'MILO Pine') }, { token })).status).toBe(400)
  expect(await count('volunteer_people')).toBe(0)
  const pending = await Promise.all([
    request('commit', body, { token }),
    request('commit', body, { token, key: 'volunteer-import-two' }),
  ])
  expect(pending.map(item => item.status)).toEqual([201, 201])
  const receipts = await Promise.all(pending.map(item => item.json() as Promise<{ id: string; importedCount: number; replayed: boolean }>))
  expect(receipts[0].id).toBe(receipts[1].id)
  expect(receipts.map(item => item.importedCount)).toEqual([3, 3])
  expect(receipts.filter(item => item.replayed)).toHaveLength(1)
  expect(await count('volunteer_people')).toBe(3)
  expect(await count('volunteer_people_events')).toBe(3)
  expect(await count('volunteer_import_batches')).toBe(1)
  expect((await execute(`SELECT p.display_name,s.program_id,s.location_id FROM volunteer_people p JOIN volunteer_people_scopes s
    ON p.organization_id=s.organization_id AND p.id=s.person_id ORDER BY p.display_name`).all()).results).toEqual([
    { display_name: 'Harper Vale', program_id: 'a1', location_id: 'ax' },
    { display_name: 'Milo Pine', program_id: 'a1', location_id: 'ax' },
    { display_name: 'Ng, Sky', program_id: 'a1', location_id: 'ax' },
  ])
  const replay = await (await request('preview', { csv: 'display_name\nMilo Pine\nHarper Vale\n"Ng, Sky"' }, { token })).json() as Preview
  expect(replay.completed).toEqual({ id: receipts[0].id, importedCount: 3 })
  expect(replay.previewDigest).toBeNull()
  expect((await execute(`SELECT COUNT(*) AS count FROM volunteer_people_events e JOIN volunteer_import_batches i
    ON i.request_id=e.request_id AND i.organization_id=e.organization_id AND i.actor_account_id=e.actor_account_id`).first('count'))).toBe(3)

  // Access is evaluated on each replay even when a successful receipt exists.
  await execute("UPDATE organization_memberships SET state='revoked',version=version+1 WHERE id='md-a'").run()
  expect((await request('commit', body, { token })).status).toBe(404)
})

it('blocks malformed rows, possible duplicates and unauthorized scopes with zero partial writes', async () => {
  const { request, count, execute, token } = await fixtureForImports()
  const malformed = await (await request('preview', { csv: 'display_name\nParker Willow\nTwo, Cells\nparker willow' }, { token })).json() as Preview
  expect(malformed.issues.map(issue => issue.line)).toEqual([3, 4])
  expect(malformed.previewDigest).toBeNull()
  expect(await count('volunteer_people')).toBe(0)

  const review = await (await request('preview', { csv }, { token })).json() as Preview
  for (const operation of ['preview', 'commit']) {
    const body = operation === 'preview' ? { csv } : { csv, previewDigest: review.previewDigest }
    expect((await request(operation, { ...body, programId: 'a2' }, { token })).status).toBe(404)
    expect((await request(operation, { ...body, locationId: 'ay' }, { token })).status).toBe(404)
    expect((await request(operation, { ...body, programId: 'b1', locationId: 'bx' }, { token, organization: 'org-b' })).status).toBe(404)
    expect((await request(operation, body, { transport: 'browser' })).status).toBe(404)
  }
  expect(await count('volunteer_people')).toBe(0)
  await execute("INSERT INTO volunteer_people VALUES('unrelated','org-a','MILO PINE',1)").run()
  await execute("INSERT INTO volunteer_people_scopes VALUES('org-a','unrelated','a1','ax')").run()
  expect((await request('commit', { csv, previewDigest: review.previewDigest }, { token })).status).toBe(409)
  const checked = await (await request('preview', { csv }, { token })).json() as Preview
  expect(checked.issues).toEqual([{ line: 4, message: expect.stringContaining('existing record') }])
  expect(checked.previewDigest).toBeNull()
  expect(await count('volunteer_people')).toBe(1)
  expect(await count('volunteer_people_events')).toBe(0)
  expect(await count('volunteer_import_batches')).toBe(0)
})

it('commits only one whole batch when two previews share a name', async () => {
  const { request, count, execute, token } = await fixtureForImports()
  const files = ['display_name\nSasha Maple\nRemy Park\nAlex Drew', 'display_name\nAlex Drew\nCharlie Lake\nAvery Moss']
  const reviews = await Promise.all(files.map(async csv => await (await request('preview', { csv }, { token })).json() as Preview))
  for (const review of reviews) expect(review.previewDigest).toMatch(/^[a-f0-9]{64}$/)
  const commits = await Promise.all(files.map((csv, index) => request('commit', { csv, previewDigest: reviews[index].previewDigest }, {
    token, key: 'volunteer-import-overlap-' + index,
  })))
  expect(commits.map(result => result.status).sort()).toEqual([201, 409])
  expect(await count('volunteer_people')).toBe(3)
  expect(await count('volunteer_people_events')).toBe(3)
  expect(await count('volunteer_import_batches')).toBe(1)
  expect(await execute("SELECT COUNT(*) AS count FROM volunteer_people WHERE display_name='Alex Drew'").first('count')).toBe(1)
})

it('routes imports through the fixed hosted native Worker and its authenticated scope', async () => {
  const fixture = await databaseFixture()
  fixture.ctx.clock.now = Date.now
  const owner = await issueSession(fixture.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  const origin = 'https://ovelle.org'
  const env = {
    APP_ENV: 'production', DB: fixture.db, AUTH_EMAIL: { send: async () => ({ messageId: 'fixture' }) } as unknown as SendEmail,
    AUTH_ORIGIN: origin, AUTH_RP_ID: 'ovelle.org', AUTH_EMAIL_FROM: 'accounts@mail.ovelle.org',
    TURNSTILE_SITE_KEY: 'fixture-site', TURNSTILE_SECRET_KEY: 'fixture-secret',
    AUTH_ADMISSION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(29))).replaceAll('=', ''),
    ASSETS: { fetch: async () => new Response('asset') }, STORAGE: {}, R2_ACCOUNT_ID: 'fixture', R2_BUCKET_NAME: 'fixture',
  }
  function send(path: string, body: Record<string, unknown>, authenticated = true) {
    const request = new Request(origin + path, {
      method: 'POST',
      headers: {
        'CF-Connecting-IP': '192.0.2.9',
        'Content-Type': 'application/json',
        'Idempotency-Key': 'volunteer-hosted-import',
        ...(authenticated ? { Authorization: `Bearer ${owner.token}` } : {}),
      },
      body: JSON.stringify({ ...sampleScope, csv, ...body }),
    })
    Object.defineProperty(request, 'cf', { value: { colo: 'TST' } })
    return productionWorker.fetch(request as Parameters<typeof productionWorker.fetch>[0], env)
  }
  const path = '/organizations/org-a/volunteer-imports/'
  expect((await send('/api/v1' + path + 'preview', {})).status).toBe(404)
  expect((await send('/api/v1/native' + path + 'preview', {}, false)).status).toBe(401)
  const review = await send('/api/v1/native' + path + 'preview', {})
  expect(review.status).toBe(200)
  const { previewDigest } = await review.json() as Preview
  expect(previewDigest).toMatch(/^[a-f0-9]{64}$/)
  const committed = await send('/api/v1/native' + path + 'commit', { previewDigest })
  expect(committed.status).toBe(201)
  expect(await committed.json()).toMatchObject({ importedCount: 3, replayed: false })
})
