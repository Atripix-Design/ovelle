import { beforeEach, expect, it } from 'vitest'
import { issueSession, type IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { createStage0Backend } from '../../../src/cloudflare/stage0/backend'
import { loadStage0Config } from '../../../src/cloudflare/stage0/config'
import { runVolunteerEmailDelivery, volunteerEmailRuntime } from '../../../src/cloudflare/stage0/volunteer/placement-email-delivery'
import { databaseFixture } from './database'

let f: Awaited<ReturnType<typeof databaseFixture>>
let coordinator: IssuedSession, volunteer: IssuedSession, other: IssuedSession
let backend: ReturnType<typeof createStage0Backend>
let nextKey = 0
let outboundMessages = 0
let bindings: Record<string, string>
const scope = { programId: 'a1', locationId: 'ax' }
const org = '/api/v1/organizations/org-a'
const portal = '/api/v1/volunteer'
const hour = 3_600_000

function request(path: string, actor: IssuedSession, data?: object, csrf = true) {
  const headers = new Headers()
  if (actor.principal.transport === 'browser') {
    headers.set('Cookie', `__Host-ovelle_session=${actor.token}`)
    headers.set('Origin', f.ctx.config.origin)
    if (csrf && actor.csrfToken) headers.set('X-CSRF-Token', actor.csrfToken)
  } else headers.set('Authorization', `Bearer ${actor.token}`)
  if (data) {
    headers.set('Content-Type', 'application/json')
    headers.set('Idempotency-Key', `volunteer-portal-test-${++nextKey}`)
  }
  const url = actor.principal.transport === 'desktop' ? path.replace('/api/v1/', '/api/v1/native/') : path
  return new Request(f.ctx.config.origin + url, {
    method: data ? 'POST' : 'GET', headers, body: data && JSON.stringify(data),
  })
}

function call(path: string, actor: IssuedSession, data?: object, csrf?: boolean) {
  return backend.fetch(request(path, actor, data, csrf), '192.0.2.1')
}

async function invite(personId: string, email: string, occurrenceId = 'shift') {
  const res = await call(`${org}/volunteer-invitations`, coordinator, { ...scope, personId, email, roleId: 'pack', occurrenceId })
  expect(res.status).toBe(201)
  const value = await res.json() as { url: string }
  return new URL(value.url).hash.slice(1)
}

beforeEach(async () => {
  outboundMessages = 0
  f = await databaseFixture()
  bindings = {
    APP_ENV: 'development', AUTH_ORIGIN: 'https://dev.ovelle.org', AUTH_RP_ID: 'dev.ovelle.org',
    AUTH_EMAIL_FROM: 'fixture@example.test', TURNSTILE_SITE_KEY: 'fixture-site', TURNSTILE_SECRET_KEY: 'fixture-secret',
    AUTH_ADMISSION_KEY: 'A'.repeat(43),
  }
  f.ctx.config = loadStage0Config(bindings)
  coordinator = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  volunteer = await issueSession(f.ctx, { accountId: 'b', method: 'password' }, 'browser')
  other = await issueSession(f.ctx, { accountId: 'c', method: 'password' }, 'browser')
  backend = createStage0Backend(bindings, {
    db: f.db, clock: f.ctx.clock, ids: f.ctx.ids, email: { async send() { outboundMessages++; return { messageId: 'fixture' } } },
    volunteerEmailAvailable: true,
  })
  const now = f.ctx.clock.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('shift','org-a','a1','ax','Food distribution',?,?,1,'published')", now + hour, now + 3 * hour),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','shift','pack','Packer',1)"),
    f.execute("INSERT INTO volunteer_people VALUES('p1','org-a','First volunteer',?)", now),
    f.execute("INSERT INTO volunteer_people VALUES('p2','org-a','Second volunteer',?)", now),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','shift','pack','p1','ready','a',?)", now),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','shift','pack','p2','ready','a',?)", now),
  ])
})

it('queues each opted-in shift and review event once for its verified recipient, without backfill', async () => {
  const preferences = `${portal}/email-preferences`
  expect(await (await call(preferences, volunteer)).json()).toEqual({ available: true, enabled: false, activity: [] })
  expect((await call(preferences, volunteer, { enabled: true, email: 'other@example.test' })).status).toBe(400)
  expect((await call(preferences, volunteer, { enabled: true }, false)).status).toBe(403)
  const originalToken = await invite('p1', 'b@example.test')
  expect((await call(`${portal}/invitation/accept`, volunteer, { token: originalToken })).status).toBe(200)
  expect(await (await call(preferences, volunteer, { enabled: true })).json()).toEqual({ available: true, enabled: true, activity: [] })

  const now = f.ctx.clock.now()
  const edit = {
    ...scope, title: 'Food distribution updated', startsAt: now + hour, endsAt: now + 3 * hour, capacity: 1,
    expectedTitle: 'Food distribution', expectedStartsAt: now + hour, expectedEndsAt: now + 3 * hour, expectedCapacity: 1,
  }
  const patch = () => backend.fetch(new Request(f.ctx.config.origin + '/api/v1/native/organizations/org-a/volunteer-occurrences/shift', {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${coordinator.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'email-edit-replay' },
    body: JSON.stringify(edit),
  }), '192.0.2.1')
  expect((await patch()).status).toBe(200)
  expect((await patch()).status).toBe(200)
  const originalAssignment = await f.execute("SELECT id FROM volunteer_assignments WHERE occurrence_id='shift'").first<string>('id')
  const cancel = () => {
    const req = request(`${org}/volunteer-assignments/${originalAssignment}/cancel`, coordinator,
      { ...scope, reason: 'Private coordinator note' })
    req.headers.set('Idempotency-Key', 'email-cancel-replay')
    return backend.fetch(req, '192.0.2.1')
  }
  expect((await cancel()).status).toBe(200)
  expect((await cancel()).status).toBe(200)

  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('second','org-a','a1','ax','Garden setup',?,?,1,'published')", now + 4 * hour, now + 5 * hour),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','second','pack','Packer',1)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','second','pack','p1','ready','a',?)", now),
  ])
  const token = await invite('p1', 'b@example.test', 'second')
  const { id } = await (await call(`${portal}/invitation/accept`, volunteer, { token })).json() as { id: string }
  expect(await (await call(`${portal}/invitation/accept`, volunteer, { token })).json()).toEqual({ id })
  const secondAssignment = await f.execute("SELECT id FROM volunteer_assignments WHERE occurrence_id='second'").first<string>('id')
  f.advance(4 * hour)
  expect((await call(`${org}/volunteer-assignments/${secondAssignment}/check-in`, coordinator, scope)).status).toBe(200)
  f.advance(hour)
  expect((await call(`${org}/volunteer-assignments/${secondAssignment}/check-out`, coordinator, scope)).status).toBe(200)
  expect((await call(`${portal}/placements/${id}/hours`, volunteer, {
    startAt: now + 4 * hour, endAt: now + 5 * hour, breakMinutes: 10,
  })).status).toBe(201)
  expect(await f.execute('SELECT count(*) AS total FROM volunteer_email_outbox').first('total')).toBe(3)
  const submissionId = await f.execute('SELECT id FROM volunteer_hours_submissions').first<string>('id')
  const review = () => {
    const req = request(`${org}/volunteer-hours/${submissionId}/review`, coordinator,
      { ...scope, decision: 'approve', approvedMinutes: 50, reason: null })
    req.headers.set('Idempotency-Key', 'email-review-replay')
    return backend.fetch(req, '192.0.2.1')
  }
  expect((await review()).status).toBe(200)
  expect((await review()).status).toBe(200)
  expect(await (await call(preferences, other)).json()).toEqual({ available: true, enabled: false, activity: [] })
  expect(outboundMessages).toBe(0)

  const messages: unknown[] = []
  const send = volunteerEmailRuntime({ ...bindings, VOLUNTEER_EMAIL_ENABLED: 'true', AUTH_EMAIL: {
    async send(message: unknown) { messages.push(message); return { messageId: `<fixture${messages.length}@example.test>` } },
  } }, 'development')!
  await Promise.all([runVolunteerEmailDelivery(f.db, send, f.ctx.clock.now), runVolunteerEmailDelivery(f.db, send, f.ctx.clock.now)])
  await runVolunteerEmailDelivery(f.db, send, f.ctx.clock.now)
  expect(messages).toHaveLength(4)
  expect(messages).toEqual(expect.arrayContaining([
    expect.objectContaining({ subject: 'Volunteer shift updated', text: expect.stringContaining('Food distribution updated') }),
    expect.objectContaining({ subject: 'Volunteer shift canceled', text: expect.stringContaining('Food distribution updated') }),
    expect.objectContaining({ subject: 'Volunteer shift confirmed', text: expect.stringContaining('Garden setup') }),
    expect.objectContaining({ subject: 'Volunteer hours approved', text: expect.stringContaining('Approved time: 50 minutes.') }),
  ]))
  for (const message of messages) {
    expect(message).toMatchObject({ to: { email: 'b@example.test' }, from: { email: 'fixture@example.test' } })
    expect(JSON.stringify(message)).not.toContain('Private coordinator note')
  }
  const { activity } = await (await call(preferences, volunteer)).json() as { activity: { state: string }[] }
  expect(activity.map(item => item.state)).toEqual(['accepted', 'accepted', 'accepted', 'accepted'])
})

it('retries a definite rate rejection and preserves uncertain claims and opt-outs', async () => {
  const preferences = `${portal}/email-preferences`
  const now = f.ctx.clock.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('second','org-a','a1','ax','Garden setup',?,?,1,'published')", now + 4 * hour, now + 5 * hour),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','second','pack','Packer',1)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','second','pack','p2','ready','a',?)", now),
  ])
  expect((await call(preferences, volunteer, { enabled: true })).status).toBe(200)
  expect((await call(preferences, other, { enabled: true })).status).toBe(200)
  const p1 = await invite('p1', 'b@example.test'), p2 = await invite('p2', 'c@example.test', 'second')
  expect((await call(`${portal}/invitation/accept`, volunteer, { token: p1 })).status).toBe(200)
  expect((await call(`${portal}/invitation/accept`, other, { token: p2 })).status).toBe(200)
  const attempts: string[] = []
  const send = volunteerEmailRuntime({ ...bindings, VOLUNTEER_EMAIL_ENABLED: 'true', AUTH_EMAIL: {
    async send({ to }: { to: { email: string } }) {
      attempts.push(to.email)
      if (to.email === 'c@example.test') throw new Error('Fixture transport lost its acknowledgement')
      if (attempts.filter(email => email === to.email).length === 1)
        throw Object.assign(new Error('Fixture rejected request'), { code: 'E_RATE_LIMIT_EXCEEDED' })
      return { messageId: 'accepted-fixture' }
    },
  } }, 'development')!
  expect(volunteerEmailRuntime({ ...bindings, AUTH_EMAIL: { async send() { throw new Error('No provider request expected') } } }, 'development')).toBeUndefined()
  await runVolunteerEmailDelivery(f.db, send, f.ctx.clock.now)
  expect(attempts).toEqual(['b@example.test', 'c@example.test'])
  expect(await (await call(preferences, volunteer)).json()).toMatchObject({ activity: [{ state: 'retry' }] })
  expect(await (await call(preferences, other)).json()).toMatchObject({ activity: [{ state: 'unknown' }] })
  expect((await call(`${portal}/placements`, other)).status).toBe(200)
  await runVolunteerEmailDelivery(f.db, send, f.ctx.clock.now)
  expect(attempts).toHaveLength(2)
  f.advance(60_000)
  await runVolunteerEmailDelivery(f.db, send, f.ctx.clock.now)
  expect(attempts).toEqual(['b@example.test', 'c@example.test', 'b@example.test'])
  expect(await (await call(preferences, volunteer)).json()).toMatchObject({ activity: [{ state: 'accepted' }] })

  const assignment = await f.execute("SELECT id FROM volunteer_assignments WHERE occurrence_id='shift'").first<string>('id')
  expect((await call(`${org}/volunteer-assignments/${assignment}/cancel`, coordinator, {
    ...scope, reason: 'No longer needed',
  })).status).toBe(200)
  expect(await (await call(preferences, volunteer, { enabled: false })).json()).toMatchObject({
    enabled: false, activity: [{ state: 'skipped', kind: 'shift_canceled' }, { state: 'accepted' }],
  })
  expect((await call(preferences, volunteer, { enabled: true })).status).toBe(200)
  // Simulate a persisted send interrupted after its claim. Later runs classify it without submitting again.
  await f.execute("UPDATE volunteer_email_outbox SET state='sending' WHERE recipient_account_id='c'").run()
  f.advance(20 * 60_000)
  await runVolunteerEmailDelivery(f.db, send, f.ctx.clock.now)
  expect(attempts).toHaveLength(3)
  expect(await (await call(preferences, other)).json()).toMatchObject({ activity: [{ state: 'unknown' }] })
})

it('confirms one placement, permits only its volunteer to submit hours, and shows the staff approval', async () => {
  const privateNote = 'Fictional coordinator-only readiness note'
  await f.execute("INSERT INTO volunteer_readiness_decisions VALUES('ready-1','org-a','shift','pack','p1','ready',?,'a',?)", privateNote, f.ctx.clock.now()).run()
  const token = await invite('p1', 'b@example.test')
  const preview = await call(`${portal}/invitation/preview`, volunteer, { token })
  expect(preview.status).toBe(200)
  expect(preview.headers.get('Cache-Control')).toContain('no-store')
  expect(await preview.json()).toMatchObject({ title: 'Food distribution', role: 'Packer', accepted: false })
  expect((await call(`${portal}/invitation/preview`, volunteer, { token }, false)).status).toBe(403)
  expect((await call(`${portal}/invitation/preview`, other, { token })).status).toBe(404)
  const claimed = await call(`${portal}/invitation/accept`, volunteer, { token })
  expect(claimed.status).toBe(200)
  const { id } = await claimed.json() as { id: string }
  expect(await (await call(`${portal}/invitation/accept`, volunteer, { token })).json()).toEqual({ id })
  expect(await (await call(`${portal}/placements`, other)).json()).toEqual({ placements: [] })
  const assignmentId = await f.execute('SELECT id FROM volunteer_assignments WHERE person_id=?', 'p1').first<string>('id')
  const startAt = Math.floor((f.ctx.clock.now() + hour) / 60_000) * 60_000, endAt = startAt + hour
  const hours = { startAt, endAt, breakMinutes: 10 }
  expect((await call(`${portal}/placements/${id}/hours`, volunteer, hours)).status).toBe(400)
  expect((await call(`${portal}/placements/${id}/hours`, volunteer, { ...hours, startAt: startAt - 3 * hour, endAt: endAt - 3 * hour })).status).toBe(409)
  f.advance(hour)
  const checkIn = request(`${org}/volunteer-assignments/${assignmentId}/check-in`, coordinator, scope)
  expect((await backend.fetch(checkIn, '192.0.2.1')).status).toBe(200)
  f.advance(hour)
  const checkOut = request(`${org}/volunteer-assignments/${assignmentId}/check-out`, coordinator, scope)
  expect((await backend.fetch(checkOut, '192.0.2.1')).status).toBe(200)
  expect((await call(`${portal}/placements/${id}/hours`, other, hours)).status).toBe(404)
  expect((await call(`${portal}/placements/${id}/hours`, volunteer, { ...hours, breakMinutes: 60 })).status).toBe(400)
  expect((await call(`${portal}/placements/${id}/hours`, volunteer, hours)).status).toBe(201)
  expect((await call(`${portal}/placements/${id}/hours`, volunteer, hours)).status).toBe(201)
  expect(await f.execute('SELECT count(*) AS total FROM volunteer_hours_submissions').first('total')).toBe(1)
  expect(await (await call(`${portal}/placements`, volunteer)).json()).toMatchObject({
    placements: [{ id, hoursState: 'pending', approvedMinutes: null }],
  })
  expect(await (await call(`${portal}/updates`, volunteer)).json()).toMatchObject({
    updates: [{ placementId: id, kind: 'confirmed', sequence: 0 }],
  })
  const submissionId = await f.execute('SELECT id FROM volunteer_hours_submissions').first<string>('id')
  const approval = request(`${org}/volunteer-hours/${submissionId}/review`, coordinator, {
    ...scope, decision: 'approve', approvedMinutes: 50, reason: null,
  })
  expect((await backend.fetch(approval, '192.0.2.1')).status).toBe(200)
  const placementBody = await (await call(`${portal}/placements`, volunteer)).text()
  expect(placementBody).not.toContain(privateNote)
  expect(JSON.parse(placementBody)).toMatchObject({ placements: [{ id, hoursState: 'approved', approvedMinutes: 50 }] })
})

it('keeps a private notice history and the same calendar identity across a change and cancellation', async () => {
  const now = f.ctx.clock.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('second','org-a','a1','ax','Garden setup',?,?,1,'published')", now + 4 * hour, now + 5 * hour),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','second','pack','Packer',1)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','second','pack','p1','ready','a',?)", now),
  ])
  const token = await invite('p1', 'b@example.test')
  const secondToken = await invite('p1', 'b@example.test', 'second')
  const accept = (value: string) => call(`${portal}/invitation/accept`, volunteer, { token: value })
  const { id } = await (await accept(token)).json() as { id: string }
  expect(await (await accept(token)).json()).toEqual({ id })
  const { id: secondId } = await (await accept(secondToken)).json() as { id: string }
  const updates = async () => (await (await call(`${portal}/updates`, volunteer)).json() as {
    updates: { placementId: string; kind: string; sequence: number; occurredAt: number }[]
  }).updates
  expect(await updates()).toHaveLength(2)
  expect((await updates()).map(row => row.placementId)).toEqual(expect.arrayContaining([id, secondId]))
  expect(await (await call(`${portal}/updates`, other)).json()).toEqual({ updates: [] })

  const path = `${portal}/placements/${id}/calendar`
  expect((await call(path, other)).status).toBe(404)
  expect((await call(path, coordinator)).status).toBe(404)
  const first = await call(path, volunteer)
  expect(first.headers.get('Cache-Control')).toBe('no-store')
  expect(first.headers.get('Content-Disposition')).toBe('attachment; filename="ovelle-shift.ics"')
  expect(first.headers.get('Content-Type')).toBe('text/calendar; charset=utf-8')
  const initial = await first.text()
  const uid = (calendar: string) => calendar.replace(/\r\n /g, '').match(/^UID:[^\r\n]+/m)?.[0]
  expect(initial).toContain('SEQUENCE:0\r\n')
  expect(initial).toContain('STATUS:CONFIRMED\r\n')
  expect(initial).toContain('SUMMARY:Food distribution\r\n')
  expect(initial).toContain('LOCATION:AX\r\n')
  expect(uid(initial)).toMatch(/^UID:[0-9a-f]{64}@dev\.ovelle\.org$/)
  expect(uid(await (await call(`${portal}/placements/${secondId}/calendar`, volunteer)).text())).not.toBe(uid(initial))

  const changedTitle = `Food, packing; ${'é'.repeat(45)}`
  f.advance(1_000)
  const edit = {
    ...scope, title: changedTitle, startsAt: now + hour, endsAt: now + 3 * hour, capacity: 1,
    expectedTitle: 'Food distribution', expectedStartsAt: now + hour, expectedEndsAt: now + 3 * hour, expectedCapacity: 1,
  }
  const patch = () => backend.fetch(new Request(f.ctx.config.origin + '/api/v1/native/organizations/org-a/volunteer-occurrences/shift', {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${coordinator.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'calendar-edit-replay' },
    body: JSON.stringify(edit),
  }), '192.0.2.1')
  expect((await patch()).status).toBe(200)
  expect((await patch()).status).toBe(200)
  const changed = await (await call(path, volunteer)).text()
  expect(uid(changed)).toBe(uid(initial))
  expect(changed).toContain('SEQUENCE:1\r\n')
  expect(changed.replace(/\r\n /g, '')).toContain(`SUMMARY:Food\\, packing\\; ${'é'.repeat(45)}\r\n`)
  expect(changed.split('\r\n').every(line => new TextEncoder().encode(line).length <= 75)).toBe(true)

  f.advance(1_000)
  const assignment = await f.execute("SELECT id FROM volunteer_assignments WHERE occurrence_id='shift'").first<string>('id')
  const cancel = () => {
    const req = request(`${org}/volunteer-assignments/${assignment}/cancel`, coordinator, { ...scope, reason: 'Private coordinator note' })
    req.headers.set('Idempotency-Key', 'calendar-cancel-replay')
    return backend.fetch(req, '192.0.2.1')
  }
  expect((await cancel()).status).toBe(200)
  expect((await cancel()).status).toBe(200)
  await f.execute("UPDATE volunteer_occurrences SET title='New use of the former shift',starts_at=?,ends_at=? WHERE id='shift'",
    now + 8 * hour, now + 9 * hour).run()
  const canceled = await (await call(path, volunteer)).text()
  expect(uid(canceled)).toBe(uid(initial))
  expect(canceled.replace(/\r\n /g, '')).toContain(`SUMMARY:Food\\, packing\\; ${'é'.repeat(45)}\r\n`)
  expect(canceled.match(/^DTSTART:[^\r\n]+/m)?.[0]).toBe(initial.match(/^DTSTART:[^\r\n]+/m)?.[0])
  expect(canceled).toContain('SEQUENCE:2\r\n')
  expect(canceled).toContain('STATUS:CANCELLED\r\n')
  expect(canceled).not.toContain('Private coordinator note')
  expect(await (await call(path, volunteer)).text()).toBe(canceled)
  expect((await updates()).filter(row => row.placementId === id)).toMatchObject([
    { kind: 'canceled', sequence: 2, occurredAt: now + 2_000 },
    { kind: 'changed', sequence: 1, occurredAt: now + 1_000 },
    { kind: 'confirmed', sequence: 0, occurredAt: now },
  ])
  expect((await updates()).filter(row => row.placementId === secondId)).toHaveLength(1)
  expect(outboundMessages).toBe(0)
})

it('protects the last place during concurrent confirmations', async () => {
  const first = await invite('p1', 'b@example.test')
  const second = await invite('p2', 'c@example.test')
  const responses = await Promise.all([
    call(`${portal}/invitation/accept`, volunteer, { token: first }),
    call(`${portal}/invitation/accept`, other, { token: second }),
  ])
  expect(responses.map(response => response.status).sort()).toEqual([200, 409])
  expect(await f.execute('SELECT count(*) AS total FROM volunteer_assignments').first('total')).toBe(1)
})

it('invalidates replaced invites and hides canceled and draft shifts', async () => {
  const replaced = await invite('p1', 'b@example.test')
  const token = await invite('p1', 'b@example.test')
  expect((await call(`${portal}/invitation/accept`, volunteer, { token: replaced })).status).toBe(404)
  await f.execute("UPDATE volunteer_occurrences SET status='canceled' WHERE id='shift'").run()
  expect((await call(`${portal}/invitation/accept`, volunteer, { token })).status).toBe(404)
  await f.execute("UPDATE volunteer_occurrences SET status='draft' WHERE id='shift'").run()
  expect((await call(`${org}/volunteer-invitations`, coordinator, {
    ...scope, occurrenceId: 'shift', roleId: 'pack', personId: 'p1', email: 'b@example.test',
  })).status).toBe(409)
})

it('publishes recruitment independently, shows only public fields, and records a reviewed application without reserving capacity', async () => {
  const publicPath = `${portal}/opportunities`
  const publicList = () => backend.fetch(new Request(f.ctx.config.origin + publicPath), '192.0.2.1')
  expect(await (await publicList()).json()).toEqual({ opportunities: [] })
  const open = await call(`${org}/volunteer-recruitment/shift/listing`, coordinator, { ...scope, listed: true })
  expect(open.status).toBe(200)
  const listed = await (await publicList()).json() as { opportunities: { id: string }[] }
  expect(listed.opportunities).toHaveLength(1)
  const [listing] = listed.opportunities
  expect(Object.keys(listing).sort()).toEqual(['endsAt', 'id', 'organizationName', 'startsAt', 'timeZone', 'title'])
  const path = `${publicPath}/${listing.id}/apply`
  expect((await call(path, volunteer, {}, false)).status).toBe(403)
  expect((await call(path, volunteer, {})).status).toBe(201)
  expect((await call(path, volunteer, {})).status).toBe(201)
  expect(await f.execute('SELECT count(*) AS total FROM volunteer_recruitment_applications').first('total')).toBe(1)
  expect(await f.execute('SELECT count(*) AS total FROM volunteer_assignments').first('total')).toBe(0)
  expect(await (await call(`${portal}/applications`, other)).json()).toEqual({ applications: [] })
  expect(await (await call(`${portal}/applications`, volunteer)).json()).toMatchObject({ applications: [{ id: listing.id, status: 'pending' }] })
  const queuePath = `${org}/volunteer-recruitment/shift/overview`
  expect((await call(queuePath, volunteer, scope)).status).toBe(404)
  expect(await (await call(queuePath, coordinator, scope)).json()).toMatchObject({
    listed: true, canManage: true, applicants: [{ email: 'b@example.test', status: 'pending' }],
  })
  expect((await call(`${org}/volunteer-recruitment/shift/listing`, coordinator, { ...scope, listed: false })).status).toBe(200)
  expect(await (await publicList()).json()).toEqual({ opportunities: [] })
  expect((await call(path, other, {})).status).toBe(409)
  expect(await (await call(`${portal}/applications`, volunteer)).json()).toMatchObject({ applications: [{ status: 'closed' }] })
})

it('does not expose canceled listings or list shifts without room and derives confirmation from the assignment', async () => {
  const open = `${org}/volunteer-recruitment/shift/listing`
  const publicPath = `${portal}/opportunities`
  const publicList = () => backend.fetch(new Request(f.ctx.config.origin + publicPath), '192.0.2.1')
  expect((await call(open, coordinator, { ...scope, listed: true })).status).toBe(200)
  const listed = await (await publicList()).json() as { opportunities: { id: string }[] }
  expect((await call(`${publicPath}/${listed.opportunities[0].id}/apply`, volunteer, {})).status).toBe(201)
  const token = await invite('p1', 'b@example.test')
  expect((await call(`${portal}/invitation/accept`, volunteer, { token })).status).toBe(200)
  expect(await (await publicList()).json()).toEqual({ opportunities: [] })
  expect((await call(`${publicPath}/${listed.opportunities[0].id}/apply`, other, {})).status).toBe(409)
  expect(await (await call(`${portal}/applications`, volunteer)).json()).toMatchObject({ applications: [{ status: 'confirmed' }] })
  const assignmentId = await f.execute('SELECT id FROM volunteer_assignments').first<string>('id')
  expect((await call(`${org}/volunteer-assignments/${assignmentId}/cancel`, coordinator, { ...scope, reason: 'Canceled by staff' })).status).toBe(200)
  await f.execute("UPDATE volunteer_occurrences SET status='canceled' WHERE id='shift'").run()
  expect(await (await publicList()).json()).toEqual({ opportunities: [] })
  expect((await call(open, coordinator, { ...scope, listed: true })).status).toBe(409)
})
