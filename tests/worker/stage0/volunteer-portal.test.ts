import type { D1PreparedStatement } from '@cloudflare/workers-types'
import { beforeEach, expect, it } from 'vitest'
import { issueSession, type IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { createStage0Backend } from '../../../src/cloudflare/stage0/backend'
import { loadStage0Config } from '../../../src/cloudflare/stage0/config'
import { runVolunteerEmailDelivery, volunteerEmailRuntime } from '../../../src/cloudflare/stage0/volunteer/placement-email-delivery'
import { queuePlacementReminders } from '../../../src/cloudflare/stage0/volunteer/placement-email-events'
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
    f.execute("INSERT INTO volunteer_people_scopes VALUES('org-a','p1','a1','ax')"),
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

function captureOperationalMail() {
  const messages: { subject: string; text: string; to: { email: string } }[] = []
  const send = volunteerEmailRuntime({ ...bindings, VOLUNTEER_EMAIL_ENABLED: 'true', AUTH_EMAIL: {
    async send(message: typeof messages[number]) { messages.push(message); return { messageId: `<operations-${messages.length}@example.test>` } },
  } }, 'development')!
  return { messages, run: () => runVolunteerEmailDelivery(f.db, send, f.ctx.clock.now) }
}

async function optInAfterAssignment(actor: IssuedSession, token: string) {
  expect((await call(`${portal}/invitation/accept`, actor, { token })).status).toBe(200)
  expect((await call(`${portal}/email-preferences`, actor, { enabled: true })).status).toBe(200)
}

async function placeReminderShift() {
  const start = f.ctx.clock.now() + 26 * hour
  await f.execute("UPDATE volunteer_occurrences SET starts_at=?,ends_at=? WHERE id='shift'", start, start + hour).run()
  await optInAfterAssignment(volunteer, await invite('p1', 'b@example.test'))
  return start
}

it('queues one opted-in placement reminder when due and skips late consent', async () => {
  const start = await placeReminderShift()
  const now = f.ctx.clock.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('second','org-a','a1','ax','Garden setup',?,?,1,'published')", start, start + hour),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','second','pack','Packer',1)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','second','pack','p2','ready','a',?)", now),
  ])
  const second = await invite('p2', 'c@example.test', 'second')
  expect((await call(`${portal}/invitation/accept`, other, { token: second })).status).toBe(200)
  const { messages, run } = captureOperationalMail()
  await run()
  expect(messages).toEqual([])

  f.advance(2 * hour + 1)
  expect((await call(`${portal}/email-preferences`, other, { enabled: true })).status).toBe(200)
  await queuePlacementReminders(f.db, f.ctx.clock.now(), 12)
  expect(await f.execute("SELECT kind FROM volunteer_scheduled_email_outbox").all()).toMatchObject({ results: [{ kind: 'shift_reminder' }] })
  expect(await f.execute(`SELECT id FROM volunteer_email_outbox WHERE state IN ('queued','retry') AND next_attempt_at<=?
    ORDER BY next_attempt_at,id LIMIT 12`, f.ctx.clock.now()).all()).toMatchObject({ results: [] })
  await Promise.all([run(), run()])
  await run()
  expect(messages).toHaveLength(1)
  expect(messages[0]).toMatchObject({
    to: { email: 'b@example.test' }, subject: 'Volunteer shift reminder',
    text: expect.stringContaining(`Scheduled start (UTC): ${new Date(start).toISOString()}`),
  })
  expect(messages[0].text).toContain('https://dev.ovelle.org/volunteer')
  expect(await (await call(`${portal}/email-preferences`, other)).json()).toMatchObject({ enabled: true, activity: [] })
  expect(await (await call(`${portal}/email-preferences`, volunteer)).json()).toMatchObject({
    activity: [{ kind: 'shift_reminder', state: 'accepted' }],
  })
})

it('skips a queued reminder when the shift changes after the original due time', async () => {
  const start = await placeReminderShift()
  f.advance(2 * hour)
  await queuePlacementReminders(f.db, f.ctx.clock.now(), 12)
  f.advance(60_000)
  const changes = {
    ...scope, title: 'Food distribution updated', startsAt: start, endsAt: start + hour, capacity: 1,
    expectedTitle: 'Food distribution', expectedStartsAt: start, expectedEndsAt: start + hour, expectedCapacity: 1,
  }
  const edit = new Request(`${f.ctx.config.origin}/api/v1/native/organizations/org-a/volunteer-occurrences/shift`, {
    method: 'PATCH', headers: {
      Authorization: `Bearer ${coordinator.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'reminder-move-test',
    }, body: JSON.stringify(changes),
  })
  expect((await backend.fetch(edit, '192.0.2.1')).status).toBe(200)
  const { messages, run } = captureOperationalMail()
  await run()
  await run()
  expect(messages.map(message => message.subject)).toEqual(['Volunteer shift updated'])
  expect(messages[0].text).toContain('Food distribution updated')
  expect(await f.execute("SELECT event_key,state FROM volunteer_scheduled_email_outbox WHERE kind='shift_reminder'").all()).toMatchObject({
    results: [{ event_key: '0', state: 'skipped' }],
  })
})

it('skips a queued reminder after cancellation while sending the cancellation notice', async () => {
  await placeReminderShift()
  f.advance(2 * hour)
  await queuePlacementReminders(f.db, f.ctx.clock.now(), 12)
  const assignment = await f.execute("SELECT id FROM volunteer_assignments WHERE occurrence_id='shift'").first('id')
  expect((await call(`${org}/volunteer-assignments/${assignment}/cancel`, coordinator, { ...scope, reason: 'Private cancellation reason' })).status).toBe(200)
  const { messages, run } = captureOperationalMail()
  await run()
  await run()
  expect(messages.map(message => message.subject)).toEqual(['Volunteer shift canceled'])
  expect(messages[0].text).not.toContain('Private cancellation reason')
  expect(await f.execute("SELECT state FROM volunteer_scheduled_email_outbox WHERE kind='shift_reminder'").first('state')).toBe('skipped')
})

it('does not accumulate missed reminders after the scheduled catch-up window', async () => {
  await placeReminderShift()
  f.advance(3 * hour + 1)
  const { messages, run } = captureOperationalMail()
  await run()
  expect(messages).toHaveLength(0)
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_scheduled_email_outbox WHERE kind='shift_reminder'").first('n')).toBe(0)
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
  const subscription = `${portal}/calendar-subscription`
  const anonymous = (path: string) => backend.fetch(new Request(new URL(path, f.ctx.config.origin)), '192.0.2.1')
  expect((await anonymous(subscription)).status).toBe(401)
  expect((await call(subscription, volunteer, { enabled: true }, false)).status).toBe(403)
  expect(await (await call(subscription, volunteer)).json()).toEqual({ active: false })
  const issue = async (actor: IssuedSession) => {
    const response = await call(subscription, actor, { enabled: true })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const { url, active } = await response.json() as { url: string; active: boolean }
    expect(active).toBe(true)
    expect(url).toMatch(/\/calendar-subscription\/[A-Za-z0-9_-]{43}\.ics$/)
    return url
  }
  const url = await issue(volunteer)
  const otherUrl = await issue(other)
  expect(await (await call(subscription, volunteer)).json()).toEqual({ active: true })
  expect(await (await anonymous(url)).text()).not.toContain('BEGIN:VEVENT')
  const badUrl = `${subscription}/${'Z'.repeat(43)}.ics`
  expect((await anonymous(badUrl)).status).toBe(404)
  const now = f.ctx.clock.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('second','org-a','a1','ax','Garden setup',?,?,1,'published')", now + 4 * hour, now + 5 * hour),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','second','pack','Packer',1)"),
    f.execute("INSERT INTO volunteer_occurrences VALUES('other-shift','org-a','a1','ax','Other volunteer shift',?,?,1,'published')", now + 6 * hour, now + 7 * hour),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','other-shift','pack','Packer',1)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','other-shift','pack','p2','ready','a',?)", now),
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

  const otherToken = await invite('p2', 'c@example.test', 'other-shift')
  expect((await call(`${portal}/invitation/accept`, other, { token: otherToken })).status).toBe(200)
  const otherCalendar = await (await anonymous(otherUrl)).text()
  expect(otherCalendar).toContain('SUMMARY:Other volunteer shift')
  expect(otherCalendar).not.toMatch(/Food distribution|Garden setup/)

  const feed = async () => {
    const response = await anonymous(url)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('text/calendar; charset=utf-8')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
    const calendar = await response.text()
    const events = calendar.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) ?? []
    expect(events).toHaveLength(2)
    expect(calendar).toContain('SUMMARY:Garden setup')
    expect(calendar).not.toContain('Other volunteer shift')
    return events.find(event => !event.includes('SUMMARY:Garden setup'))?.replace(/\r\n /g, '')
  }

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

  expect(await feed()).toContain(`${uid(initial)}\r\nSEQUENCE:0\r\n`)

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

  expect(await feed()).toContain(`${uid(initial)}\r\nSEQUENCE:1\r\n`)

  f.advance(1_000)
  const rename = (name: string, expectedVersion: number, key: string) => backend.fetch(new Request(f.ctx.config.origin + '/api/v1/native/organizations/org-a/locations/ax', {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${coordinator.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ name, expectedVersion }),
  }), '192.0.2.1')
  expect((await rename('Renamed venue', 1, 'calendar-rename-replay')).status).toBe(200)
  expect((await rename('Renamed venue', 1, 'calendar-rename-replay')).status).toBe(200)
  const relocated = await (await call(path, volunteer)).text()
  expect(uid(relocated)).toBe(uid(initial))
  expect(relocated).toContain('SEQUENCE:2\r\n')
  expect(relocated).toContain('LOCATION:Renamed venue\r\n')
  expect(await feed()).toContain('LOCATION:Renamed venue\r\n')
  const secondCalendar = await (await call(`${portal}/placements/${secondId}/calendar`, volunteer)).text()
  expect(secondCalendar).toContain('SEQUENCE:1\r\n')
  expect(secondCalendar).toContain('LOCATION:Renamed venue\r\n')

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
  expect(canceled).toContain('SEQUENCE:3\r\n')
  expect(canceled).toContain('LOCATION:Renamed venue\r\n')
  expect(canceled).toContain('STATUS:CANCELLED\r\n')
  expect(canceled).not.toContain('Private coordinator note')
  expect(await (await call(path, volunteer)).text()).toBe(canceled)
  expect((await updates()).filter(row => row.placementId === id)).toMatchObject([
    { kind: 'canceled', sequence: 3, occurredAt: now + 3_000 },
    { kind: 'changed', sequence: 2, occurredAt: now + 2_000 },
    { kind: 'changed', sequence: 1, occurredAt: now + 1_000 },
    { kind: 'confirmed', sequence: 0, occurredAt: now },
  ])
  expect((await updates()).filter(row => row.placementId === secondId)).toHaveLength(2)
  const canceledFeed = await feed()
  expect(canceledFeed).toContain(`${uid(initial)}\r\nSEQUENCE:3\r\n`)
  expect(canceledFeed).toContain('STATUS:CANCELLED')
  expect(canceledFeed).not.toContain('Private coordinator note')

  f.advance(7 * hour)
  coordinator = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  expect((await rename('Venue for future shifts', 2, 'calendar-rename-after-shift')).status).toBe(200)
  expect(await (await call(path, volunteer)).text()).toBe(canceled)
  expect(await (await call(`${portal}/placements/${secondId}/calendar`, volunteer)).text()).toBe(secondCalendar)

  const replacement = await issue(volunteer)
  expect(replacement).not.toBe(url)
  expect((await anonymous(url)).status).toBe(404)
  expect((await anonymous(replacement)).status).toBe(200)
  const storedDigest = await f.execute("SELECT token_digest FROM volunteer_calendar_subscriptions WHERE account_id='b'").first<string>('token_digest')
  expect(storedDigest).toMatch(/^[0-9a-f]{64}$/)
  expect(replacement).not.toContain(storedDigest ?? '')
  expect((await call(subscription, volunteer, { enabled: false }, false)).status).toBe(403)
  expect(await (await call(subscription, volunteer, { enabled: false })).json()).toEqual({ active: false })
  expect((await anonymous(replacement)).status).toBe(404)
  expect((await anonymous(otherUrl)).status).toBe(200)
  await f.execute("UPDATE accounts SET disabled_at=? WHERE id='c'", now + 2_000).run()
  expect((await anonymous(otherUrl)).status).toBe(404)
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

const intakePath = `${org}/volunteer-recruitment/shift/form`
const intakeReview = `${org}/volunteer-recruitment/shift/overview`
const intakeListing = `${org}/volunteer-recruitment/shift/listing`
const intakeFields = [
  { label: 'Which tasks interest you?', instructions: 'Use one sentence.', kind: 'text', required: true },
  { label: 'Can you attend orientation?', instructions: '', kind: 'yes_no', required: true },
  { label: 'Preferred team', instructions: '', kind: 'text', required: false },
]
async function publicIntake() {
  const response = await backend.fetch(new Request(f.ctx.config.origin + portal + '/opportunities'), '192.0.2.1')
  return await response.json() as { opportunities: { id: string; form: { version: number; fields: unknown[] } }[] }
}

it('keeps original intake versions, validates semantics, and returns private answers only to qualified staff', async () => {
  const form = { ...scope, version: 0, fields: intakeFields }
  expect((await call(intakePath, coordinator, { ...form, fields: [{ ...intakeFields[0], label: ' ' }] })).status).toBe(400)
  expect((await call(intakePath, coordinator, { ...form, fields: [{ ...intakeFields[0], kind: 'file' }] })).status).toBe(400)
  expect((await call(intakePath, coordinator, { ...form, fields: [intakeFields[0], { ...intakeFields[0], label: intakeFields[0].label.toUpperCase() }] })).status).toBe(400)
  expect((await call(intakePath, coordinator, form)).status).toBe(200)
  expect(await publicIntake()).toEqual({ opportunities: [] })
  expect((await call(intakeListing, coordinator, { ...scope, listed: true })).status).toBe(200)
  const [{ id, form: published }] = (await publicIntake()).opportunities
  expect(published).toEqual({ version: 1, fields: intakeFields })
  const application = `${portal}/opportunities/${id}/apply`
  expect((await call(application, volunteer, {})).status).toBe(409)
  expect((await call(application, volunteer, { version: 1, answers: ['Sort produce', 'false', null] })).status).toBe(400)
  expect((await call(application, volunteer, { version: 1, answers: ['  ', false, null] })).status).toBe(400)
  expect((await call(application, volunteer, { version: 1, answers: ['x'.repeat(161), false, null] })).status).toBe(400)
  expect((await call(application, volunteer, { version: 1, answers: ['Sort produce', false] })).status).toBe(400)
  expect((await call(application, volunteer, { version: 1, answers: ['Sort produce', false, null] }, false)).status).toBe(403)
  expect(await f.execute('SELECT count(*) AS n FROM volunteer_recruitment_applications').first('n')).toBe(0)
  const racing = await Promise.all([
    call(application, volunteer, { version: 1, answers: ['Sort produce', false, null] }),
    call(application, volunteer, { version: 1, answers: ['Sort produce', false, null] }),
  ])
  expect(racing.map(response => response.status)).toEqual([201, 201])
  expect(await f.execute('SELECT count(*) AS n FROM volunteer_intake_responses').first('n')).toBe(1)
  expect(await f.execute('SELECT count(*) AS n FROM volunteer_assignments').first('n')).toBe(0)

  const later = [{ ...intakeFields[0], label: 'Which shifts suit you?' }]
  const updates = await Promise.all([
    call(intakePath, coordinator, { ...scope, version: 1, fields: later }),
    call(intakePath, coordinator, { ...scope, version: 1, fields: later }),
  ])
  expect(updates.map(response => response.status).sort()).toEqual([200, 409])
  expect((await call(application, other, { version: 1, answers: ['Outdated', false, null] })).status).toBe(409)
  expect((await call(application, other, { version: 2, answers: ['Weekends'] })).status).toBe(201)
  expect((await call(intakePath, coordinator, { ...scope, version: 2, fields: [] })).status).toBe(200)

  const snapshots = await (await call(intakeReview, coordinator, scope)).json()
  expect(snapshots).toMatchObject({ form: { version: 3, fields: [] }, applicants: [
    { id: 'b', intake: { version: 1, responses: [
      { label: intakeFields[0].label, answer: 'Sort produce' },
      { label: intakeFields[1].label, answer: false },
      { label: intakeFields[2].label, answer: null },
    ] } },
    { id: 'c', intake: { version: 2, responses: [{ label: later[0].label, answer: 'Weekends' }] } },
  ] })
  expect(JSON.stringify(await publicIntake())).not.toContain('Sort produce')
  expect(JSON.stringify(await (await call(`${portal}/applications`, volunteer)).json())).not.toContain('Sort produce')
  expect((await call(intakeReview, volunteer, scope)).status).toBe(404)
  const wrongOrg = await issueSession(f.ctx, { accountId: 'b', method: 'passkey' }, 'desktop')
  expect((await call(intakeReview, wrongOrg, scope)).status).toBe(404)
  expect((await call(intakePath, wrongOrg, { ...scope, version: 3, fields: [] })).status).toBe(409)
  expect((await call(intakeReview, coordinator, { ...scope, locationId: 'ay' })).status).toBe(404)
  await f.db.batch([
    f.execute("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind,program_id,location_id) VALUES('intake-review-scope','md-a','org-a','program.read','program_location','a1','ax')"),
    f.execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','schedule.manage','a1','ax')"),
    f.execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','people.read','a1','ax')"),
  ])
  const scheduler = await issueSession(f.ctx, { accountId: 'd', method: 'passkey' }, 'desktop')
  expect(await (await call(intakeReview, scheduler, scope)).json()).toMatchObject({ canManage: true, applicants: [] })
  await f.execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','readiness.review','a1','ax')").run()
  expect(await (await call(intakeReview, scheduler, scope)).json()).toMatchObject({
    applicants: [{ id: 'b', intake: { version: 1 } }, { id: 'c', intake: { version: 2 } }],
  })
  await expect(f.execute("UPDATE volunteer_intake_responses SET answers_json='[]'").run()).rejects.toThrow('immutable_volunteer_intake_response')
  await expect(f.execute('DELETE FROM volunteer_intake_forms').run()).rejects.toThrow('immutable_volunteer_intake_form')
})

it('checks the intake version again during the application write', async () => {
  expect((await call(intakePath, coordinator, { ...scope, version: 0, fields: intakeFields })).status).toBe(200)
  expect((await call(intakeListing, coordinator, { ...scope, listed: true })).status).toBe(200)
  const [{ id }] = (await publicIntake()).opportunities
  let switched = false
  const guardedDb = new Proxy(f.db, {
    get(target, property) {
      if (property === 'batch') return async (statements: D1PreparedStatement[]) => {
        if (!switched) {
          switched = true
          // This commits after application preflight and before its guarded database write.
          expect((await call(intakePath, coordinator, { ...scope, version: 1, fields: [] })).status).toBe(200)
        }
        return target.batch(statements)
      }
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const raced = createStage0Backend(bindings, { db: guardedDb, clock: f.ctx.clock, ids: f.ctx.ids, email: { async send() { return { messageId: 'fixture' } } } })
  const path = `${portal}/opportunities/${id}/apply`
  const response = await raced.fetch(request(path, volunteer, { version: 1, answers: ['Sort produce', false, null] }), '192.0.2.1')
  expect(switched).toBe(true)
  expect(response.status).toBe(409)
  expect(await f.execute('SELECT count(*) AS n FROM volunteer_recruitment_applications').first('n')).toBe(0)
  expect(await f.execute('SELECT count(*) AS n FROM volunteer_intake_responses').first('n')).toBe(0)
})

it('shares scoped shift advice without exposing the calendar or changing commitments', async () => {
  const path = `${portal}/availability`
  const params = new URLSearchParams({ ...scope, personId: 'p1' }).toString()
  const review = `${org}/volunteer-occurrences/shift/availability?${params}`
  const settings = {
    timeZone: 'UTC',
    weekly: Array.from({ length: 7 }, (_, weekday) => ({ weekday, start: 0, end: 1440 })),
    overrides: [],
  }
  const payload = { organizationId: 'org-a', revision: 0, settings }
  const token = await invite('p1', 'b@example.test')
  expect(await (await call(path, volunteer)).json()).toEqual({ organizations: [], truncated: false })
  expect((await call(path, volunteer, payload)).status).toBe(409)
  expect((await call(`${portal}/invitation/accept`, volunteer, { token })).status).toBe(200)
  const assignmentId = await f.execute("SELECT id FROM volunteer_assignments WHERE occurrence_id='shift'").first<string>('id')

  expect(await (await call(review, coordinator)).json()).toEqual({ status: 'unknown' })
  expect((await call(review, volunteer)).status).toBe(404)
  expect((await call(review, await issueSession(f.ctx, { accountId: 'c', method: 'passkey' }, 'desktop'))).status).toBe(404)
  expect((await call(review.replace('org-a', 'org-b'), coordinator)).status).toBe(404)
  expect((await call(review.replace('locationId=ax', 'locationId=elsewhere'), coordinator)).status).toBe(404)
  expect((await call(path, other, payload)).status).toBe(409)
  expect((await call(path, volunteer, payload, false)).status).toBe(403)
  expect((await call(path, volunteer, { ...payload, accountId: 'c' })).status).toBe(400)

  const responses = await Promise.all([call(path, volunteer, payload), call(path, volunteer, payload)])
  expect(responses.map(response => response.status).sort()).toEqual([200, 409])
  expect(await (await call(review, coordinator)).json()).toEqual({ status: 'fits' })
  expect(await (await call(path, other)).json()).toEqual({ organizations: [], truncated: false })

  const starts = await f.execute("SELECT starts_at FROM volunteer_occurrences WHERE id='shift'").first<number>('starts_at')
  const date = new Date(starts!).toISOString().slice(0, 10)
  const blocked = { ...settings, overrides: [{ date, hours: null }] }
  expect((await call(path, volunteer, { ...payload, revision: 1, settings: blocked })).status).toBe(200)
  expect(await (await call(review, coordinator)).json()).toEqual({ status: 'conflicts' })
  expect(await f.execute('SELECT status FROM volunteer_assignments WHERE id=?', assignmentId).first('status')).toBe('confirmed')
  const now = f.ctx.clock.now()
  const nextStart = now + 4 * hour
  const nextDate = new Date(nextStart).toISOString().slice(0, 10)
  const nextOverride = nextDate === date ? blocked.overrides : [...blocked.overrides, { date: nextDate, hours: null }]
  expect((await call(path, volunteer, { ...payload, revision: 2, settings: { ...settings, overrides: nextOverride } })).status).toBe(200)
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('later','org-a','a1','ax','New shift',?,?,1,'published')", nextStart, nextStart + hour),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','later','pack','Packer',1)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','later','pack','p1','ready','a',?)", now),
  ])
  expect(await (await call(review.replace('/shift/', '/later/'), coordinator)).json()).toEqual({ status: 'conflicts' })
  expect((await call(`${org}/volunteer-assignments`, coordinator, { ...scope, occurrenceId: 'later', roleId: 'pack', personId: 'p1' })).status).toBe(201)
  expect((await call(path, volunteer, { ...payload, revision: 3, settings: null })).status).toBe(200)
  expect(await (await call(review, coordinator)).json()).toEqual({ status: 'unknown' })
  expect((await call(path, volunteer, payload)).status).toBe(409)
})

it('withholds linked availability when accounts conflict or lose verified access', async () => {
  const path = `${portal}/availability`
  const params = new URLSearchParams({ ...scope, personId: 'p1' }).toString()
  const review = `${org}/volunteer-occurrences/shift/availability?${params}`
  const settings = { timeZone: 'UTC', weekly: [], overrides: [] }
  const token = await invite('p1', 'b@example.test')
  expect((await call(`${portal}/invitation/accept`, volunteer, { token })).status).toBe(200)
  expect((await call(path, volunteer, { organizationId: 'org-a', revision: 0, settings })).status).toBe(200)
  expect(await (await call(review, coordinator)).json()).toEqual({ status: 'conflicts' })
  await f.execute("UPDATE accounts SET email_verified_at=NULL WHERE id='b'").run()
  expect(await (await call(review, coordinator)).json()).toEqual({ status: 'unknown' })
  await f.execute("UPDATE accounts SET email_verified_at=? WHERE id='b'", f.ctx.clock.now()).run()

  const now = f.ctx.clock.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('second','org-a','a1','ax','Sort supplies',?,?,1,'published')", now + 4 * hour, now + 5 * hour),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','second','pack','Packer',1)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','second','pack','p1','ready','a',?)", now),
  ])
  const otherToken = await invite('p1', 'c@example.test', 'second')
  expect((await call(`${portal}/invitation/accept`, other, { token: otherToken })).status).toBe(200)
  expect(await (await call(review, coordinator)).json()).toEqual({ status: 'unknown' })
  expect(await (await call(path, volunteer)).json()).toEqual({ organizations: [], truncated: false })
})

const replacementSlot = { ...scope, personId: 'p1', roleId: 'pack', occurrenceId: 'shift' }
async function replacementHold() {
  const original = await call(`${org}/volunteer-assignments`, coordinator, { ...replacementSlot, personId: 'p2' })
  expect(original.status).toBe(201)
  const originalAssignment = (await original.json() as { id: string }).id
  const queued = await call(`${org}/volunteer-occurrences/shift/waitlist`, coordinator, { ...scope, roleId: 'pack', personId: 'p1' })
  expect(queued.status).toBe(201)
  const { id: waitlist } = await queued.json() as { id: string }
  const offer = () => call(`${org}/volunteer-waitlist/${waitlist}/offers`, coordinator, { ...scope, expiresAt: f.ctx.clock.now() + hour / 2 })
  expect((await offer()).status).toBe(409)
  expect((await call(`${org}/volunteer-assignments/${originalAssignment}/cancel`, coordinator, { ...scope, reason: 'Unavailable' })).status).toBe(200)
  const offerResponse = await offer()
  expect(offerResponse.status).toBe(201)
  const { id: offerId } = await offerResponse.json() as { id: string }
  expect((await offer()).status).toBe(409)
  return { offerId, originalAssignment }
}
async function replacementLink(offerId: string) {
  const response = await call(`${org}/volunteer-invitations`, coordinator, { ...replacementSlot, email: 'b@example.test', offerId })
  expect(response.status).toBe(201)
  const { url } = await response.json() as { url: string }
  return new URL(url).hash.slice(1)
}

it('sends one signed-in waitlist link and reuses confirmation when a replacement accepts', async () => {
  const { offerId, originalAssignment } = await replacementHold()
  const originalManualToken = await replacementLink(offerId)
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_scheduled_email_outbox WHERE kind='waitlist_offer'").first('n')).toBe(0)
  expect((await call(`${portal}/email-preferences`, volunteer, { enabled: true })).status).toBe(200)
  const manualToken = await replacementLink(offerId)
  expect(await f.execute("SELECT kind FROM volunteer_scheduled_email_outbox").all()).toMatchObject({ results: [{ kind: 'waitlist_offer' }] })
  expect(await f.execute(`SELECT id FROM volunteer_email_outbox WHERE state IN ('queued','retry') AND next_attempt_at<=?
    ORDER BY next_attempt_at,id LIMIT 12`, f.ctx.clock.now()).all()).toMatchObject({ results: [] })
  const { messages, run } = captureOperationalMail()
  await Promise.all([run(), run()])
  expect(messages).toHaveLength(1)
  expect(messages[0]).toMatchObject({
    to: { email: 'b@example.test' }, subject: 'Volunteer waitlist offer',
    text: expect.stringContaining(`Offer expires (UTC): ${new Date(f.ctx.clock.now() + hour / 2).toISOString()}`),
  })
  const reference = messages[0].text.match(/https:\/\/dev\.ovelle\.org\/volunteer#([A-Za-z0-9_-]{43})$/)?.[1]
  expect(reference).toBeTruthy()
  expect(reference).not.toBe(originalManualToken)
  expect(reference).not.toBe(manualToken)
  expect((await call(`${portal}/invitation/preview`, other, { token: reference })).status).toBe(404)
  expect((await call(`${portal}/invitation/accept`, other, { token: reference })).status).toBe(404)
  expect((await call(`${portal}/invitation/accept`, volunteer, { token: reference }, false)).status).toBe(403)

  await replacementLink(offerId)
  await run()
  expect(messages).toHaveLength(1)
  expect((await call(`${portal}/invitation/preview`, volunteer, { token: manualToken })).status).toBe(404)
  expect(await (await call(`${portal}/invitation/preview`, volunteer, { token: reference })).json()).toMatchObject({ replacement: true, accepted: false })
  const accepted = await Promise.all([
    call(`${portal}/invitation/accept`, volunteer, { token: reference }),
    call(`${portal}/invitation/accept`, volunteer, { token: reference }),
  ])
  expect(accepted.map(response => response.status)).toEqual([200, 200])
  await run()
  expect(messages.map(message => message.subject)).toEqual(['Volunteer waitlist offer', 'Volunteer shift confirmed'])
  const { activity } = await (await call(`${portal}/email-preferences`, volunteer)).json() as {
    activity: { id: number; state: string }[]
  }
  expect(activity).toHaveLength(2)
  expect(new Set(activity.map(item => item.id)).size).toBe(2)
  expect(activity.every(item => item.state === 'accepted')).toBe(true)
  expect(await f.execute("SELECT status FROM volunteer_assignments WHERE id=?", originalAssignment).first('status')).toBe('canceled')
  expect(await (await call(`${portal}/email-preferences`, other)).json()).toMatchObject({ enabled: false, activity: [] })
})

it('does not deliver a withdrawn or opted-out waitlist offer', async () => {
  const { offerId } = await replacementHold()
  expect((await call(`${portal}/email-preferences`, volunteer, { enabled: true })).status).toBe(200)
  await replacementLink(offerId)
  expect((await call(`${org}/volunteer-offers/${offerId}/withdraw`, coordinator, { ...scope, reason: 'Private reason' })).status).toBe(200)
  const { messages, run } = captureOperationalMail()
  await run()
  expect(await f.execute("SELECT state FROM volunteer_scheduled_email_outbox WHERE event_key=?", offerId).first('state')).toBe('skipped')

  const next = await f.execute("SELECT id FROM volunteer_waitlist WHERE occurrence_id='shift'").first('id')
  const offer = await call(`${org}/volunteer-waitlist/${next}/offers`, coordinator, { ...scope, expiresAt: f.ctx.clock.now() + hour / 2 })
  expect(offer.status).toBe(201)
  const nextOffer = (await offer.json() as { id: string }).id
  await replacementLink(nextOffer)
  expect((await call(`${portal}/email-preferences`, volunteer, { enabled: false })).status).toBe(200)
  await run()
  expect(messages).toHaveLength(0)
  expect(await f.execute("SELECT state FROM volunteer_scheduled_email_outbox WHERE event_key=?", nextOffer).first('state')).toBe('skipped')
})

it('accepts a replacement hold exactly once in the verified browser and preserves the prior cancellation', async () => {
  const { offerId, originalAssignment } = await replacementHold()
  const token = await replacementLink(offerId)
  expect(await (await call(`${portal}/invitation/preview`, volunteer, { token })).json()).toMatchObject({ replacement: true, accepted: false, offerDeadline: f.ctx.clock.now() + hour / 2 })
  expect((await call(`${portal}/invitation/preview`, other, { token })).status).toBe(404)
  expect((await call(`${portal}/invitation/accept`, other, { token })).status).toBe(404)
  expect((await call(`${portal}/invitation/accept`, volunteer, { token }, false)).status).toBe(403)
  expect((await call(`${org}/volunteer-invitations`, coordinator, { ...replacementSlot, personId: 'p2', email: 'b@example.test', offerId })).status).toBe(409)
  expect((await call(`${org}/volunteer-invitations`, coordinator, { ...replacementSlot, programId: 'a2', email: 'b@example.test', offerId })).status).toBe(409)
  expect((await call(`${org}/volunteer-assignments`, coordinator, { ...replacementSlot, personId: 'p2' })).status).toBe(409)
  const accept = () => call(`${portal}/invitation/accept`, volunteer, { token })
  const first = await Promise.all([accept(), accept()])
  expect(first.map(response => response.status)).toEqual([200, 200])
  const identities = await Promise.all(first.map(response => response.json() as Promise<{ id: string }>))
  expect(identities[0]).toEqual(identities[1])
  expect(await (await accept()).json()).toEqual(identities[0])
  expect(await f.execute("SELECT status FROM volunteer_assignments WHERE id=?", originalAssignment).first('status')).toBe('canceled')
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_assignments WHERE occurrence_id='shift' AND status='confirmed'").first('n')).toBe(1)
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_waitlist_events WHERE offer_id=? AND action='accept' AND actor_account_id='b'", offerId).first('n')).toBe(1)
  const placements = await (await call(`${portal}/placements`, volunteer)).json()
  expect(placements).toMatchObject({ placements: [{ id: identities[0].id, title: 'Food distribution', assignmentStatus: 'confirmed' }] })
  const assigned = await f.execute("SELECT id FROM volunteer_assignments WHERE occurrence_id='shift' AND status='confirmed'").first('id')
  expect((await call(`${org}/volunteer-assignments/${assigned}/cancel`, coordinator, { ...scope, reason: 'Replacement is unavailable' })).status).toBe(200)
  expect(await (await accept()).json()).toEqual(identities[0])
  expect(await (await call(`${portal}/placements`, volunteer)).json()).toMatchObject({ placements: [{ id: identities[0].id, assignmentStatus: 'canceled' }] })
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_assignments WHERE occurrence_id='shift'").first('n')).toBe(2)
})

it('refuses a replacement after its hold expires and leaves the place available', async () => {
  const { offerId } = await replacementHold()
  const token = await replacementLink(offerId)
  f.advance(hour / 2)
  expect((await call(`${portal}/invitation/preview`, volunteer, { token })).status).toBe(404)
  expect((await call(`${portal}/invitation/accept`, volunteer, { token })).status).toBe(404)
  expect((await call(`${org}/volunteer-assignments`, coordinator, { ...replacementSlot, personId: 'p2' })).status).toBe(201)
  expect(await f.execute("SELECT state FROM volunteer_offers WHERE id=?", offerId).first('state')).toBe('expired')
})

it('preserves the offer and refuses a replacement when the candidate acquires a conflicting commitment', async () => {
  const { offerId } = await replacementHold()
  const token = await replacementLink(offerId)
  const now = f.ctx.clock.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('conflict','org-a','a1','ax','Overlapping work',?,?,1,'published')", now + hour, now + hour * 2),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','conflict','pack','Packer',1)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','conflict','pack','p1','ready','a',?)", now),
  ])
  expect((await call(`${org}/volunteer-assignments`, coordinator, { ...replacementSlot, occurrenceId: 'conflict' })).status).toBe(201)
  expect((await call(`${portal}/invitation/accept`, volunteer, { token })).status).toBe(409)
  expect(await f.execute("SELECT state FROM volunteer_offers WHERE id=?", offerId).first('state')).toBe('offered')
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_waitlist_events WHERE offer_id=? AND action='accept'", offerId).first('n')).toBe(0)
})
