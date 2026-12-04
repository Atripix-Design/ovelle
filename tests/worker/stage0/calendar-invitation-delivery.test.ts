import { beforeEach, expect, it } from 'vitest'
import { issueSession, type IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { saveLocation } from '../../../src/cloudflare/stage0/access/commands'
import { acceptOwnershipTransfer, requestOwnershipTransfer } from '../../../src/cloudflare/stage0/staff/ownership'
import { cancelAssignment } from '../../../src/cloudflare/stage0/volunteer/assignment'
import { runCalendarInvitations } from '../../../src/cloudflare/stage0/volunteer/calendar-invitation-delivery'
import { getCalendarOrganizerStatus, registerCalendarOrganizer, setCalendarInvitationConsent, setCalendarOrganizerEnabled, type VerifiedCalendarOrganizer } from '../../../src/cloudflare/stage0/volunteer/calendar-organizer'
import { acceptPortalInvite, createPortalInvite } from '../../../src/cloudflare/stage0/volunteer/portal'
import { databaseFixture } from './database'

const organizationId = 'org-a'
const scope = { programId: 'a1', locationId: 'ax' }
const organizer = {
  organizationId, accountId: 'a', provider: 'google',
  connectionId: 'verified-connection', calendarId: 'selected-calendar',
} as const
let f: Awaited<ReturnType<typeof databaseFixture>>
let owner: IssuedSession, volunteer: IssuedSession, otherOwner: IssuedSession
let sequence: number

function command(actor: IssuedSession) {
  return { ...f.ctx, principal: actor.principal, idempotencyKey: `calendar-test-key-${++sequence}` }
}

beforeEach(async () => {
  f = await databaseFixture()
  sequence = 0
  owner = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  volunteer = await issueSession(f.ctx, { accountId: 'c', method: 'password' }, 'browser')
  otherOwner = await issueSession(f.ctx, { accountId: 'b', method: 'passkey' }, 'desktop')
  const now = f.ctx.clock.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('shift','org-a','a1','ax','Pantry packing',?,?,1,'published')",
      now + 3_600_000, now + 7_200_000),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','shift','pack','Packer',1)"),
    f.execute("INSERT INTO volunteer_people VALUES('person','org-a','Volunteer',?)", now),
    f.execute("INSERT INTO volunteer_people_scopes VALUES('org-a','person','a1','ax')"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','shift','pack','person','ready','a',?)", now),
  ])
  const { url } = await createPortalInvite(command(owner), organizationId, {
    ...scope, occurrenceId: 'shift', personId: 'person', roleId: 'pack', email: 'c@example.test',
  })
  await acceptPortalInvite(command(volunteer), new URL(url).hash.slice(1))
})

async function optIn(provider: 'google' | 'microsoft' = 'google') {
  await registerCalendarOrganizer(command(owner), { ...organizer, provider })
  await setCalendarOrganizerEnabled(command(owner), organizationId, true)
  await setCalendarInvitationConsent(command(volunteer), organizationId, true)
}

type RequestLog = { url: URL; method: string; body: Record<string, unknown> }
function providerFixture(onRequest?: (request: RequestLog) => void | Response | Promise<void | Response>) {
  const calls: RequestLog[] = []
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    const body = request.body ? await request.json() as Record<string, unknown> : {}
    const record = { url: new URL(request.url), method: request.method, body }
    calls.push(record)
    expect(request.headers.get('Authorization')).toBe('Bearer fixture-token')
    const response = await onRequest?.(record)
    if (response) return response
    if (record.method === 'POST') return Response.json({ id: body.id ?? 'graph-event-id' }, { status: 201 })
    return new Response(null, { status: 204 })
  }
  const accessToken = async (selected: VerifiedCalendarOrganizer) => {
    expect(selected).toEqual({ ...organizer, provider: selected.provider })
    return { state: 'authorized', accessToken: 'fixture-token' } as const
  }
  return { calls, deps: { db: f.db, now: f.ctx.clock.now, fetcher, accessToken } }
}

it('rejects the wrong user, retains the organizer on replay, and scopes consent to an accepted placement', async () => {
  await expect(registerCalendarOrganizer(command(otherOwner), organizer)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(registerCalendarOrganizer(command(otherOwner), { ...organizer, accountId: 'b' })).rejects.toMatchObject({ code: 'not_found' })
  await registerCalendarOrganizer(command(owner), organizer)
  await setCalendarOrganizerEnabled(command(owner), organizationId, true)
  await registerCalendarOrganizer(command(owner), organizer)
  await expect(registerCalendarOrganizer(command(owner), { ...organizer, connectionId: 'another' })).rejects.toMatchObject({ code: 'conflict' })
  await expect(setCalendarOrganizerEnabled(command(otherOwner), organizationId, false)).rejects.toMatchObject({ code: 'not_found' })
  await expect(setCalendarInvitationConsent(command(volunteer), 'org-b', true)).rejects.toMatchObject({ code: 'not_found' })
  await expect(setCalendarInvitationConsent(command(otherOwner), organizationId, true)).rejects.toMatchObject({ code: 'not_found' })
  const { calls, deps } = providerFixture()
  expect(await runCalendarInvitations(deps, organizationId)).toEqual({ delivered: 0, failed: 0, skipped: 0 })
  expect(await runCalendarInvitations(deps, 'org-b')).toEqual({ delivered: 0, failed: 0, skipped: 0 })
  expect(calls).toHaveLength(0)
  expect(await f.execute('SELECT account_id,connection_id,state,version FROM volunteer_calendar_organizers').first())
    .toEqual({ account_id: 'a', connection_id: 'verified-connection', state: 'active', version: 2 })
})

it.each(['google', 'microsoft'] as const)('creates, updates, and cancels one %s event across concurrent sweeps and replays', async provider => {
  await optIn(provider)
  const { calls, deps } = providerFixture()
  const runs = await Promise.all([runCalendarInvitations(deps, organizationId), runCalendarInvitations(deps, organizationId)])
  expect(runs.reduce((count, run) => count + run.delivered, 0)).toBe(1)
  await runCalendarInvitations(deps, organizationId)
  expect(calls.map(call => call.method)).toEqual(['POST'])
  const created = calls[0]
  expect(created.url.host).toBe(provider === 'google' ? 'www.googleapis.com' : 'graph.microsoft.com')
  expect(created.url.pathname.endsWith('/calendars/selected-calendar/events')).toBe(true)
  if (provider === 'google') {
    expect(created.body).toMatchObject({ summary: 'Pantry packing', attendees: [{ email: 'c@example.test' }] })
    expect(created.url.searchParams.get('sendUpdates')).toBe('all')
  } else {
    expect(created.body).toMatchObject({ subject: 'Pantry packing', attendees: [{ emailAddress: { address: 'c@example.test' } }] })
  }
  const id = created.body.id ?? 'graph-event-id'

  await saveLocation(command(owner), { organizationId, id: 'ax', expectedVersion: 1, name: 'New venue' })
  await runCalendarInvitations(deps, organizationId)
  await runCalendarInvitations(deps, organizationId)
  expect(calls.map(call => call.method)).toEqual(['POST', 'PATCH'])
  expect(calls[1].body.location).toEqual(provider === 'google' ? 'New venue' : { displayName: 'New venue' })
  expect(calls[1].url.pathname.endsWith('/' + id)).toBe(true)

  const assignmentId = await f.execute("SELECT id FROM volunteer_assignments WHERE occurrence_id='shift'").first<string>('id')
  expect(assignmentId).not.toBeNull()
  // Inject the same immutable revision a dated upstream change would produce.
  // The public shift editor currently rejects moving confirmed attendance slots.
  await f.execute(`INSERT INTO volunteer_placement_notices
    SELECT organization_id,assignment_id,sequence+1,'changed',title,location,starts_at+86400000,ends_at+86400000,?
    FROM volunteer_placement_notices WHERE organization_id=? AND assignment_id=? AND sequence=1`,
  f.ctx.clock.now(), organizationId, assignmentId!).run()
  await runCalendarInvitations(deps, organizationId)
  await runCalendarInvitations(deps, organizationId)
  expect(calls.map(call => call.method)).toEqual(['POST', 'PATCH', 'PATCH'])
  expect(calls[2].url.pathname).toBe(calls[1].url.pathname)
  const nextDate = new Date(f.ctx.clock.now() + 86_400_000 + 3_600_000).toISOString()
  expect(calls[2].body.start).toEqual(provider === 'google'
    ? { dateTime: nextDate } : { dateTime: nextDate.slice(0, -1), timeZone: 'UTC' })

  await cancelAssignment(command(owner), { ...scope, organizationId, assignmentId: assignmentId!, reason: 'Private note' })
  await runCalendarInvitations(deps, organizationId)
  await runCalendarInvitations(deps, organizationId)
  expect(calls.map(call => call.method)).toEqual(['POST', 'PATCH', 'PATCH', 'DELETE'])
  expect(calls[3].url.pathname).toBe(calls[1].url.pathname)
  expect(await f.execute('SELECT remote_event_id,generation FROM volunteer_calendar_invitation_deliveries').first())
    .toEqual({ remote_event_id: null, generation: 1 })
})

it('rechecks consent after token lookup and removes an event when consent changes during create', async () => {
  await optIn()
  const first = providerFixture()
  await runCalendarInvitations({ ...first.deps, accessToken: async () => {
    await setCalendarInvitationConsent(command(volunteer), organizationId, false)
    return { state: 'authorized', accessToken: 'fixture-token' } as const
  } }, organizationId)
  expect(first.calls).toHaveLength(0)

  await setCalendarInvitationConsent(command(volunteer), organizationId, true)
  const second = providerFixture(async request => {
    if (request.method === 'POST') await setCalendarInvitationConsent(command(volunteer), organizationId, false)
  })
  expect(await runCalendarInvitations(second.deps, organizationId)).toMatchObject({ delivered: 1 })
  await runCalendarInvitations(second.deps, organizationId)
  await runCalendarInvitations(second.deps, organizationId)
  expect(second.calls.map(call => call.method)).toEqual(['POST', 'DELETE'])
  expect(second.calls[1].url.pathname.endsWith('/' + second.calls[0].body.id)).toBe(true)
})

it('recovers an ambiguous Microsoft create for a withdrawn volunteer without posting another invitation', async () => {
  await optIn('microsoft')
  let marker: object | undefined
  const { calls, deps } = providerFixture(request => {
    if (request.method === 'POST') {
      marker = (request.body.singleValueExtendedProperties as object[])[0]
      throw new Error('the response was lost after commit')
    }
    if (request.method === 'GET') {
      expect(request.url.pathname).toBe('/v1.0/me/calendars/selected-calendar/events')
      return Response.json({ value: [{ id: 'recoverable-event', singleValueExtendedProperties: [marker] }] })
    }
  })
  expect(await runCalendarInvitations(deps, organizationId)).toMatchObject({ failed: 1 })
  await setCalendarInvitationConsent(command(volunteer), organizationId, false)
  f.advance(60_001)
  expect(await runCalendarInvitations(deps, organizationId)).toMatchObject({ delivered: 1 })
  await runCalendarInvitations(deps, organizationId)
  expect(calls.map(request => request.method)).toEqual(['POST', 'GET', 'DELETE'])
  expect(calls[2].url.pathname).toBe('/v1.0/me/calendars/selected-calendar/events/recoverable-event')
})

it('withdraws a delivered invitation when the volunteer account loses access', async () => {
  await optIn()
  const { calls, deps } = providerFixture()
  expect(await runCalendarInvitations(deps, organizationId)).toMatchObject({ delivered: 1 })
  await f.execute("UPDATE accounts SET disabled_at=? WHERE id='c'", f.ctx.clock.now()).run()
  expect(await runCalendarInvitations(deps, organizationId)).toMatchObject({ delivered: 1 })
  await runCalendarInvitations(deps, organizationId)
  expect(calls.map(request => request.method)).toEqual(['POST', 'DELETE'])
  expect(calls[1].body).toEqual({})
})

it('rejects provider redirects without forwarding calendar credentials', async () => {
  await optIn()
  const { calls, deps } = providerFixture(() => Response.redirect('https://unexpected.example.test/external', 302))
  expect(await runCalendarInvitations(deps, organizationId)).toMatchObject({ failed: 1 })
  expect(calls.map(request => request.url.host)).toEqual(['www.googleapis.com'])
})

it('drains by canceling the old event and rebinds only after withdrawal is settled', async () => {
  await optIn()
  const { calls, deps } = providerFixture()
  const replacement = { ...organizer, connectionId: 'replacement-connection', calendarId: 'replacement-calendar' }
  expect(await runCalendarInvitations(deps, organizationId)).toMatchObject({ delivered: 1 })
  const originalEvent = calls[0].body.id
  await setCalendarOrganizerEnabled(command(owner), organizationId, false)
  expect(await getCalendarOrganizerStatus(command(owner), organizationId)).toEqual({ state: 'draining', outstanding: true })
  await expect(registerCalendarOrganizer(command(owner), replacement)).rejects.toMatchObject({ code: 'conflict' })
  await expect(setCalendarOrganizerEnabled(command(owner), organizationId, true)).rejects.toMatchObject({ code: 'conflict' })
  await saveLocation(command(owner), { organizationId, id: 'ax', expectedVersion: 1, name: 'Changed while draining' })
  expect(await runCalendarInvitations(deps, organizationId)).toMatchObject({ delivered: 1 })
  expect(calls.map(call => call.method)).toEqual(['POST', 'DELETE'])
  expect(calls[1].url.pathname.endsWith('/' + originalEvent)).toBe(true)
  expect(await getCalendarOrganizerStatus(command(owner), organizationId)).toEqual({ state: 'drained', outstanding: false })

  await registerCalendarOrganizer(command(owner), replacement)
  expect(await getCalendarOrganizerStatus(command(owner), organizationId)).toEqual({ state: 'inactive', outstanding: false })
  expect(await runCalendarInvitations(deps, organizationId)).toMatchObject({ delivered: 0 })
  await setCalendarOrganizerEnabled(command(owner), organizationId, true)
  const accessToken = async (selected: VerifiedCalendarOrganizer) => {
    expect(selected).toEqual(replacement)
    return { state: 'authorized', accessToken: 'fixture-token' } as const
  }
  expect(await runCalendarInvitations({ ...deps, accessToken }, organizationId)).toMatchObject({ delivered: 1 })
  expect(calls.map(call => call.method)).toEqual(['POST', 'DELETE', 'POST'])
  expect(calls[2].url.pathname.endsWith('/replacement-calendar/events')).toBe(true)
  expect(calls[2].body.id).not.toBe(originalEvent)
  const { results } = await f.execute('SELECT organizer_epoch,remote_event_id FROM volunteer_calendar_invitation_deliveries ORDER BY organizer_epoch').all()
  expect(results).toEqual([
    { organizer_epoch: 1, remote_event_id: null },
    { organizer_epoch: 2, remote_event_id: calls[2].body.id },
  ])
})

it('retains ambiguous events on verified revocation and blocks both replacement and reuse of old credentials', async () => {
  await optIn()
  const { calls, deps } = providerFixture(() => { throw new Error('ambiguous result in the provider') })
  expect(await runCalendarInvitations(deps, organizationId)).toMatchObject({ failed: 1 })
  expect(calls.map(call => call.method)).toEqual(['POST'])
  await setCalendarOrganizerEnabled(command(owner), organizationId, false)
  const replacement = { ...organizer, connectionId: 'replacement-connection' }
  await expect(registerCalendarOrganizer(command(owner), replacement)).rejects.toMatchObject({ code: 'conflict' })
  f.advance(60_001)
  let lookups = 0
  const accessToken = async () => {
    lookups++
    return { state: 'revoked' } as const
  }
  expect(await runCalendarInvitations({ ...deps, accessToken }, organizationId)).toMatchObject({ failed: 1 })
  expect(await getCalendarOrganizerStatus(command(owner), organizationId)).toEqual({ state: 'authorization_lost', outstanding: true })
  await runCalendarInvitations({ ...deps, accessToken }, organizationId)
  expect(lookups).toBe(1)
  expect(calls.map(call => call.method)).toEqual(['POST'])
  expect(await f.execute('SELECT create_pending FROM volunteer_calendar_invitation_deliveries').first('create_pending')).toBe(1)
  await registerCalendarOrganizer(command(owner), organizer)
  await expect(setCalendarOrganizerEnabled(command(owner), organizationId, true)).rejects.toMatchObject({ code: 'conflict' })
  await expect(registerCalendarOrganizer(command(owner), replacement)).rejects.toMatchObject({ code: 'conflict' })
})

it('stops provider reconciliation when the organizer starts draining mid-request', async () => {
  await optIn()
  let providerEventId: unknown
  const { calls, deps } = providerFixture(async request => {
    if (request.method === 'POST') {
      providerEventId = request.body.id
      await setCalendarOrganizerEnabled(command(owner), organizationId, false)
      return new Response(null, { status: 409 })
    }
    if (request.method === 'GET') {
      return Response.json({ id: providerEventId, extendedProperties: { private: { ovelleEvent: providerEventId } } })
    }
  })
  expect(await runCalendarInvitations(deps, organizationId)).toMatchObject({ failed: 1 })
  expect(calls.map(call => call.method)).toEqual(['POST'])
  f.advance(3_600_001)
  expect(await runCalendarInvitations(deps, organizationId)).toMatchObject({ delivered: 1 })
  expect(calls.map(call => call.method)).toEqual(['POST', 'GET', 'DELETE'])
  owner = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  expect(await getCalendarOrganizerStatus(command(owner), organizationId)).toEqual({ state: 'drained', outstanding: false })
})

it('preserves an in-flight event after ownership transfer and stops authorizing provider calls for the former owner', async () => {
  await optIn()
  await f.execute('INSERT INTO passkey_users(account_id,user_handle) VALUES(?,?)', 'c', 'c'.repeat(43)).run()
  await f.execute("INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at) VALUES('transfer-key','c','AA',0,'singleDevice',0,'[]','Fixture',?)", f.ctx.clock.now()).run()
  const nextOwner = await issueSession(f.ctx, { accountId: 'c', method: 'passkey' }, 'browser')
  const transfer = await requestOwnershipTransfer(command(owner), {
    organizationId, targetMembershipId: 'mc-a', expectedOwnerVersion: 1, expectedTargetVersion: 1,
  })
  const { calls, deps } = providerFixture(async request => {
    if (request.method === 'POST') await acceptOwnershipTransfer(command(nextOwner), { organizationId, transferId: transfer.id, expectedVersion: 1 })
  })
  expect(await runCalendarInvitations(deps, organizationId)).toMatchObject({ delivered: 1 })
  expect(calls.map(call => call.method)).toEqual(['POST'])
  expect(await getCalendarOrganizerStatus(command(nextOwner), organizationId)).toEqual({ state: 'authorization_lost', outstanding: true })
  await setCalendarOrganizerEnabled(command(nextOwner), organizationId, false)
  await expect(registerCalendarOrganizer(command(nextOwner), { ...organizer, accountId: 'c' })).rejects.toMatchObject({ code: 'conflict' })
  await expect(getCalendarOrganizerStatus(command(owner), organizationId)).rejects.toMatchObject({ code: 'not_found' })
  let oldCredentialLookups = 0
  await runCalendarInvitations({
    ...deps,
    accessToken: async () => {
      oldCredentialLookups++
      throw new Error('former owner credentials must not be requested')
    },
  }, organizationId)
  expect(oldCredentialLookups).toBe(0)
  expect(calls.map(call => call.method)).toEqual(['POST'])
  expect(await f.execute('SELECT remote_event_id,organizer_epoch FROM volunteer_calendar_invitation_deliveries').first())
    .toEqual({ remote_event_id: calls[0].body.id, organizer_epoch: 1 })
})
