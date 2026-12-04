import type { ScheduledController } from '@cloudflare/workers-types'
import { beforeEach, expect, it } from 'vitest'
import { saveLocation } from '../../../src/cloudflare/stage0/access/commands'
import { issueSession, type IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { loadStage0Config } from '../../../src/cloudflare/stage0/config'
import { setCalendarInvitationConsent } from '../../../src/cloudflare/stage0/volunteer/calendar-organizer'
import { sealCalendarOrganizerCredential } from '../../../src/cloudflare/stage0/volunteer/calendar-organizer-vault'
import { runScheduledCalendarInvitations } from '../../../src/cloudflare/stage0/volunteer/calendar-invitation-schedule'
import { acceptPortalInvite, createPortalInvite } from '../../../src/cloudflare/stage0/volunteer/portal'
import developmentWorker from '../../../src/cloudflare/worker-development'
import { databaseFixture } from './database'

const origin = 'https://dev.ovelle.org'
const vault = { keyMaterial: new Uint8Array(32).fill(17), keyVersion: 'schedule-key' }
const bindings = {
  APP_ENV: 'development', AUTH_ORIGIN: origin, AUTH_RP_ID: 'dev.ovelle.org', AUTH_EMAIL_FROM: 'fixture@dev.mail.ovelle.org',
  TURNSTILE_SITE_KEY: 'fixture-site', TURNSTILE_SECRET_KEY: 'fixture-secret',
  CALENDAR_ORGANIZER_ENABLED: 'true', CALENDAR_ORGANIZER_ORGANIZATIONS: 'org-a', CALENDAR_ORGANIZER_PROVIDERS: 'google',
  CALENDAR_ORGANIZER_VAULT_KEY: btoa(String.fromCharCode(...vault.keyMaterial)).replaceAll('=', ''), CALENDAR_ORGANIZER_VAULT_KEY_VERSION: vault.keyVersion,
  AUTH_GOOGLE_CONNECTION_ID: 'google', AUTH_GOOGLE_CONNECTION_VERSION: '1', AUTH_GOOGLE_CLIENT_ID: 'schedule-client', AUTH_GOOGLE_CLIENT_SECRET: 'schedule-secret',
}
let f: Awaited<ReturnType<typeof databaseFixture>>
let volunteer: IssuedSession
let sequence: number

const command = (actor: IssuedSession) => ({ ...f.ctx, principal: actor.principal, idempotencyKey: `calendar-scheduler-test-${++sequence}` })
const tick = () => ({ scheduledTime: f.ctx.clock.now(), cron: '*/5 * * * *' } as ScheduledController)
const env = (organizations = 'org-a') => ({ ...bindings, DB: f.db, CALENDAR_ORGANIZER_ORGANIZATIONS: organizations })

beforeEach(async () => {
  f = await databaseFixture()
  sequence = 0
  volunteer = await issueSession(f.ctx, { accountId: 'c', method: 'password' }, 'browser')
  await f.execute(`INSERT INTO identity_connections(id,protocol,provider,issuer,client_id,created_at)
    VALUES('google','oidc','google','https://accounts.google.com','schedule-client',1)`).run()
})

async function seedOrganizer(letter: 'a' | 'b' | 'c', placements = 1) {
  const accountId = letter === 'c' ? 'd' : letter
  const organizationId = `org-${letter}`, programId = `${letter}1`, locationId = `${letter}x`
  const now = f.ctx.clock.now()
  const config = loadStage0Config(bindings)
  if (letter === 'c') await f.db.batch([
    f.execute("INSERT INTO organizations(id,name,owner_account_id,created_by_account_id,created_at) VALUES('org-c','C','d','d',?)", now),
    f.execute("INSERT INTO programs(id,organization_id,name) VALUES('c1','org-c','Fixture')"),
    f.execute("INSERT INTO locations(id,organization_id,name) VALUES('cx','org-c','Fixture')"),
  ])
  const owner = await issueSession(f.ctx, { accountId, method: 'passkey' }, 'desktop')
  const connectionId = letter.repeat(43), calendarId = `calendar-${letter}`, identityId = `identity-${letter}`
  const binding = { organizationId, accountId, provider: 'google' as const, calendarId, connectionId, epoch: 1,
    clientId: 'schedule-client', configurationVersion: 1, identityId, identityVersion: 1, identityConnectionVersion: 1 }
  const ciphertext = await sealCalendarOrganizerCredential({ refreshToken: `refresh-${letter}` }, vault, config, binding, 1)
  await f.db.batch([
    f.execute(`INSERT INTO external_identities(id,account_id,connection_id,issuer,subject,created_at)
      VALUES(?,?,'google','https://accounts.google.com',?,?)`, identityId, accountId, `subject-${letter}`, now),
    f.execute("INSERT INTO volunteer_calendar_organizers VALUES(?,?,'google',?,?,'active',1,1)", organizationId, accountId, connectionId, calendarId),
    f.execute(`INSERT INTO volunteer_calendar_organizer_credentials(connection_id,organization_id,account_id,provider,calendar_id,
      organizer_epoch,client_id,configuration_version,identity_id,identity_version,identity_connection_version,key_version,ciphertext,created_at)
      VALUES(?,?,?,'google',?,1,'schedule-client',1,?,1,1,?,?,?)`,
    connectionId, organizationId, accountId, calendarId, identityId, vault.keyVersion, ciphertext, now),
  ])
  for (let index = 0; index < placements; index++) {
    const occurrenceId = `shift-${letter}-${index}`, personId = `person-${letter}-${index}`
    const begins = now + (index + 1) * 3_600_000
    await f.db.batch([
      f.execute("INSERT INTO volunteer_occurrences VALUES(?,?,?,?,'Fixture shift',?,?,1,'published')", occurrenceId, organizationId, programId, locationId, begins, begins + 60_000),
      f.execute("INSERT INTO volunteer_role_requirements VALUES(?,?,'helper','Fixture role',1)", organizationId, occurrenceId),
      f.execute("INSERT INTO volunteer_people VALUES(?,?,'Fixture',?)", personId, organizationId, now),
      f.execute('INSERT INTO volunteer_people_scopes VALUES(?,?,?,?)', organizationId, personId, programId, locationId),
      f.execute("INSERT INTO volunteer_readiness VALUES(?,?,'helper',?,'ready',?,?)", organizationId, occurrenceId, personId, accountId, now),
    ])
    const { url } = await createPortalInvite(command(owner), organizationId, { programId, locationId, occurrenceId, roleId: 'helper', personId, email: 'c@example.test' })
    await acceptPortalInvite(command(volunteer), new URL(url).hash.slice(1))
  }
  await setCalendarInvitationConsent(command(volunteer), organizationId, true)
  return { owner, organizationId, calendarId, locationId }
}

function providerFixture(onRefresh?: (account: string) => Response | void | Promise<Response | void>,
  onEvent?: (method: string, calendar: string, path: string) => Response | void | Promise<Response | void>) {
  const refreshes: string[] = []
  const events: Array<{ method: string; calendar: string; path: string; body: Record<string, unknown> }> = []
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    expect(init?.redirect).toBe('manual')
    if (url.href === 'https://oauth2.googleapis.com/token') {
      const token = new URLSearchParams(String(init?.body)).get('refresh_token')!
      const account = token.split('-').at(-1)!
      refreshes.push(account)
      const response = await onRefresh?.(account)
      return response ?? Response.json({ access_token: `access-${account}`, token_type: 'Bearer', expires_in: 3600 })
    }
    expect(url.origin).toBe('https://www.googleapis.com')
    const calendar = url.pathname.split('/')[4]
    const method = init?.method ?? 'GET'
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer access-${calendar.at(-1)}`)
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
    events.push({ method, calendar, path: url.pathname, body })
    const response = await onEvent?.(method, calendar, url.pathname)
    return response ?? (method === 'POST' ? Response.json({ id: body.id }, { status: 201 }) : new Response(null, { status: 204 }))
  }
  return { fetcher, refreshes, events }
}

const run = (fetcher: typeof fetch, organizations = 'org-a') =>
  runScheduledCalendarInvitations(env(organizations), 'development', origin, tick().scheduledTime, { now: f.ctx.clock.now, fetcher })

it('keeps actual hosted cron dark without opt-in and skips a partially migrated database', async () => {
  await seedOrganizer('a')
  const { fetcher, events } = providerFixture()
  const disabled = { ...env(), CALENDAR_ORGANIZER_ENABLED: undefined }
  expect(await runScheduledCalendarInvitations(disabled, 'development', origin, tick().scheduledTime, { now: f.ctx.clock.now, fetcher }))
    .toMatchObject({ state: 'disabled' })
  await developmentWorker.scheduled(tick(), disabled)
  expect(await f.execute('SELECT last_tick FROM volunteer_calendar_dispatch').first('last_tick')).toBeNull()
  await f.execute('DROP TABLE volunteer_calendar_dispatch').run()
  expect(await run(fetcher)).toMatchObject({ state: 'disabled' })
  expect(events).toHaveLength(0)
})

it('runs scheduled create, venue update and consent withdrawal against the same provider event', async () => {
  const { owner, organizationId, locationId } = await seedOrganizer('a')
  await seedOrganizer('b')
  const { fetcher, refreshes, events } = providerFixture()
  expect(await run(fetcher)).toEqual({ state: 'completed', organizers: 1, delivered: 1, failed: 0, skipped: 0 })
  await saveLocation(command(owner), { organizationId, id: locationId, expectedVersion: 1, name: 'Updated venue' })
  expect(await run(fetcher)).toMatchObject({ state: 'skipped' })
  f.advance(300_000)
  expect(await run(fetcher)).toMatchObject({ delivered: 1 })
  await setCalendarInvitationConsent(command(volunteer), organizationId, false)
  f.advance(300_000)
  expect(await run(fetcher)).toMatchObject({ delivered: 1 })
  expect(events.map(event => event.method)).toEqual(['POST', 'PATCH', 'DELETE'])
  expect(events.map(event => event.calendar)).toEqual(['calendar-a', 'calendar-a', 'calendar-a'])
  expect(events[1].body).toMatchObject({ location: 'Updated venue' })
  expect(events[1].path).toBe(`${events[0].path}/${events[0].body.id}`)
  expect(events[2].path).toBe(events[1].path)
  expect(refreshes).toEqual(['a'])
})

it('isolates a failed organizer and delivers on retry without duplicating the healthy organizer', async () => {
  await seedOrganizer('a')
  await seedOrganizer('b')
  let failed = false
  const { fetcher, events } = providerFixture(account => {
    if (account !== 'a' || failed) return
    failed = true
    return Response.json({ error: 'private-provider-detail' }, { status: 429 })
  })
  const initial = await run(fetcher, 'org-a,org-b')
  expect(initial).toEqual({ state: 'completed', organizers: 2, delivered: 1, failed: 1, skipped: 0 })
  expect(JSON.stringify(initial)).not.toMatch(/access-|refresh-|private-provider|calendar-|org-/)
  f.advance(300_000)
  expect(await run(fetcher, 'org-a,org-b')).toMatchObject({ delivered: 1, failed: 0 })
  expect(events.map(event => event.calendar)).toEqual(['calendar-b', 'calendar-a'])
})

it('claims overlapping ticks once and rotates the bounded organization and assignment batches', async () => {
  await seedOrganizer('a', 3)
  await seedOrganizer('b')
  await seedOrganizer('c')
  let release!: () => void
  let began!: () => void
  const started = new Promise<void>(resolve => { began = resolve })
  const hold = new Promise<void>(resolve => { release = resolve })
  const { fetcher, events } = providerFixture(async account => {
    if (account === 'a') { began(); await hold }
  })
  const organizations = 'org-a,org-b,org-c'
  const first = run(fetcher, organizations)
  await started
  try { expect(await run(fetcher, organizations)).toMatchObject({ state: 'skipped' }) }
  finally { release() }
  expect(await first).toMatchObject({ organizers: 2, delivered: 3 })
  expect(events.map(event => event.calendar)).toEqual(['calendar-a', 'calendar-a', 'calendar-b'])
  f.advance(300_000)
  expect(await run(fetcher, organizations)).toMatchObject({ organizers: 2, delivered: 2 })
  expect(events.map(event => event.calendar)).toEqual(['calendar-a', 'calendar-a', 'calendar-b', 'calendar-c', 'calendar-a'])
})

it('reserves enough request budget for two conflict-recovery paths and leaves the next assignment untouched', async () => {
  await seedOrganizer('a', 3)
  const { fetcher, refreshes, events } = providerFixture(undefined, (method, _calendar, path) => {
    if (method === 'POST') return new Response(null, { status: 409 })
    if (method === 'GET') {
      const id = path.split('/').at(-1)!
      return Response.json({ id, extendedProperties: { private: { ovelleEvent: id } } })
    }
  })
  expect(await run(fetcher)).toMatchObject({ delivered: 2, failed: 0 })
  expect(refreshes).toEqual(['a'])
  expect(events.map(event => event.method)).toEqual(['POST', 'GET', 'PATCH', 'POST', 'GET', 'PATCH'])
  expect(await f.execute('SELECT count(*) AS n FROM volunteer_calendar_invitation_deliveries').first('n')).toBe(2)
})
