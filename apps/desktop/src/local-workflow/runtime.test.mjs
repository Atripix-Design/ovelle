import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { openGuestRuntime } from './runtime.ts'

// Exercise the actual backend routes against the durable local adapter, with no server.
test('guest workflow creates and reopens an isolated local organization', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ovelle-guest-runtime-'))
  try {
    const db = join(dir, 'workspace.sqlite')
    const migrations = join(process.cwd(), 'migrations')
    const runtime = await openGuestRuntime(db, migrations)
    const send = (operation, method = 'GET', body, key = 'local-test-command-0001') => runtime.fetch('https://dev.ovelle.org/api/v1/native' + operation, {
      method, headers: { Authorization: `Bearer ${runtime.session.token}`, ...(body ? { 'Content-Type': 'application/json', 'Idempotency-Key': key } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const created = await send('/organizations', 'POST', { name: 'Local group', contactEmail: 'contact@example.test', timeZone: 'UTC', firstProgram: 'Food pantry', officeAddress: 'Center', firstEventAddress: 'Separate event venue', firstEventDescription: 'Help neighbors', firstEventBanner: null })
    assert.equal(created.status, 201, await created.clone().text())
    const organization = await created.json()
    const programs = await (await send(`/organizations/${organization.id}/programs`)).json()
    const locations = await (await send(`/organizations/${organization.id}/locations`)).json()
    assert.equal(programs.programs[0].name, 'Food pantry')
    assert.deepEqual(locations.locations.map(item => item.name), ['Separate event venue'])
    const scope = { programId: programs.programs[0].id, locationId: locations.locations.find(item => item.name === 'Separate event venue').id }
    const eventRoute = `/organizations/${organization.id}/event-drafts?programId=${scope.programId}&locationId=${scope.locationId}`
    const event = (await (await send(eventRoute)).json()).events[0]
    assert.equal(event.description, 'Help neighbors')
    const startsAt = Date.now() + 60_000, endsAt = startsAt + 3_600_000
    const payload = { ...scope, title: 'Shift', startsAt, endsAt, capacity: 5, onboardingEventId: event.id }
    const draft = await send(`/organizations/${organization.id}/volunteer-schedule`, 'POST', payload, 'local-test-command-0002')
    assert.equal(draft.status, 201, await draft.clone().text())
    const retry = await send(`/organizations/${organization.id}/volunteer-schedule`, 'POST', payload, 'local-test-command-0002')
    assert.equal(retry.status, 201)
    const occurrence = (await retry.json()).id
    assert.deepEqual({ id: occurrence }, await draft.json())
    assert.equal((await (await send(eventRoute)).json()).events.length, 0)
    const duplicate = await send(`/organizations/${organization.id}/volunteer-schedule`, 'POST', payload, 'local-test-command-0003')
    assert.equal(duplicate.status, 409)
    let sequence = 10
    const write = async (path, body) => {
      const result = await send(`/organizations/${organization.id}${path}`, 'POST', { ...scope, ...body }, `local-test-command-${String(sequence++).padStart(4, '0')}`)
      assert.ok(result.ok, `${path}: ${result.status} ${await result.clone().text()}`)
      return result.json()
    }
    const group = `/organizations/${organization.id}`
    const patch = (path, body, key) => send(group + path, 'PATCH', { ...scope, ...body }, key)
    const shiftEdit = { title: 'Edited shift', startsAt, endsAt, capacity: 6, expectedTitle: payload.title, expectedStartsAt: startsAt, expectedEndsAt: endsAt, expectedCapacity: 5 }
    const shiftPath = `/volunteer-occurrences/${occurrence}`
    for (let index = 0; index < 2; index++) {
      const edited = await patch(shiftPath, shiftEdit, 'local-test-edit-occurrence')
      assert.equal(edited.status, 200, await edited.clone().text())
      assert.equal((await edited.json()).id, occurrence)
    }
    assert.equal((await patch(shiftPath, shiftEdit, 'local-test-edit-shift-stale')).status, 409)
    const role = await write(`/volunteer-occurrences/${occurrence}/roles`, { name: 'Volunteer', capacity: 5 })
    await write(`/volunteer-occurrences/${occurrence}/publish`, {})
    const publishedEdit = { ...shiftEdit, title: 'Published shift', expectedTitle: 'Edited shift', expectedCapacity: 6 }
    assert.equal((await patch(shiftPath, { ...publishedEdit, capacity: 7 }, 'local-test-published-capacity')).status, 409)
    const renamed = await patch(shiftPath, publishedEdit, 'local-test-published-title')
    assert.equal(renamed.status, 200, await renamed.clone().text())
    const person = await write('/volunteers', { displayName: 'Local Volunteer' })
    const personPath = `/volunteers/${person.id}`
    const documentPath = `/volunteer-documents/${person.id}`
    const pdf = Buffer.from('%PDF-1.4\n% guest persistence fixture\n%%EOF\n').toString('base64')
    const version = await write(documentPath, { title: 'Fixture PDF', data: pdf, replaces: null })
    await write(`${documentPath}/${version.id}/acknowledge`, {})
    const personEdit = { displayName: 'Local Volunteer Updated', expectedName: 'Local Volunteer' }
    for (let index = 0; index < 2; index++) {
      const edited = await patch(personPath, personEdit, 'local-test-edit-volunteer')
      assert.equal(edited.status, 200, await edited.clone().text())
      assert.equal((await edited.json()).id, person.id)
    }
    assert.equal((await patch(personPath, personEdit, 'local-test-edit-volunteer-stale')).status, 409)
    const identity = { occurrenceId: occurrence, roleId: role.id, personId: person.id }
    await write('/volunteer-readiness', identity)
    await write('/volunteer-readiness/decision', { ...identity, state: 'ready', evidenceNote: 'Checked locally' })
    const early = new DatabaseSync(db, { readOnly: true })
    try { await backup(early, join(dir, 'target.sqlite')) } finally { early.close() }
    await chmod(join(dir, 'target.sqlite'), 0o600)
    const assignment = await write('/volunteer-assignments', identity)
    const committedMove = { ...publishedEdit, expectedTitle: publishedEdit.title, startsAt: startsAt + 60_000, endsAt: endsAt + 60_000 }
    assert.equal((await patch(shiftPath, committedMove, 'local-test-published-move')).status, 409)
    await write(`/volunteer-assignments/${assignment.id}/check-in`, {})
    await write(`/volunteer-assignments/${assignment.id}/check-out`, {})
    const submission = await write(`/volunteer-assignments/${assignment.id}/hours`, { startAt: 0, endAt: 180 * 60_000, breakMinutes: 0 })
    const clarification = await write(`/volunteer-hours/${submission.id}/review`, {
      decision: 'clarify', approvedMinutes: null, reason: 'Confirm the recorded break.',
    })
    await write(`/volunteer-hours/${submission.id}/clarification`, { expectedDecisionId: clarification.id, response: 'No break was taken.' })
    const approved = await write(`/volunteer-hours/${submission.id}/review`, {
      decision: 'approve', approvedMinutes: 180, reason: null, expectedDecisionId: clarification.id,
    })
    const correction = await write(`/volunteer-assignments/${assignment.id}/corrections`, { reason: 'Correct the end of service.' })
    await write(`/volunteer-corrections/${correction.id}/resolve`, {
      expectedDecisionId: approved.id, checkedInAt: 0, checkedOutAt: 165 * 60_000, approvedMinutes: 165, reason: 'Corrected after review.',
    })
    // Exercise the reads behind the workspace's implemented views against the
    // SQLite adapter, including joins and parameter reuse after real writes.
    const query = `programId=${scope.programId}&locationId=${scope.locationId}`
    for (const [path, collection] of [
      [`/volunteer-schedule?${query}&from=${startsAt - 1}&until=${endsAt + 1}`, 'occurrences'],
      [`/volunteer-readiness?${query}`, 'cases'],
      [`/volunteer-occurrences/${occurrence}/roster?${query}`, 'volunteers'],
      [`/volunteer-occurrences/${occurrence}/waitlist?${query}`, 'entries'],
      [`/volunteer-hours?${query}`, 'submissions'],
      [`/volunteer-hours/${submission.id}/history?${query}`, 'decisions'],
      [`/volunteer-corrections?${query}`, 'corrections'],
      [`/volunteer-service-history?${query}`, 'records'],
      [`/volunteers?${query}`, 'volunteers'],
    ]) {
      const response = await send(`/organizations/${organization.id}${path}`)
      assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`)
      assert.ok(Array.isArray((await response.json())[collection]), `${path}: missing ${collection}`)
    }
    const profile = await (await send(group + personPath + '?' + query)).json()
    assert.deepEqual(profile, { id: person.id, displayName: 'Local Volunteer Updated', editable: true })
    const roster = await (await send(group + shiftPath + '/roster?' + query)).json()
    assert.equal(roster.volunteers[0].personId, person.id)
    const queue = await (await send(group + '/volunteer-hours?' + query)).json()
    assert.equal(queue.submissions[0].occurrenceId, occurrence)
    assert.equal(queue.submissions[0].personId, person.id)
    const search = await send(`/organizations/${organization.id}/volunteers/search`, 'POST', { ...scope, search: 'Local' })
    assert.equal(search.status, 200, await search.clone().text())
    assert.ok((await search.json()).volunteers.some(item => item.displayName === 'Local Volunteer Updated'))
    runtime.close()

    await t.test('operator recovery restores service records', {
      skip: !['linux', 'darwin'].includes(process.platform) && 'The operator recovery CLI supports Linux and macOS only.',
    }, async () => {
      // Recover actual service records into the earlier authorized SQLite checkpoint
      // and exercise the same desktop routes on the recovered database.
      const recover = (action, database, ...extra) => JSON.parse(execFileSync(process.execPath, [
        '--experimental-sqlite', 'scripts/recover-organization.mjs', action, dir,
        database, organization.id, 'local-guest', 'history.json', ...extra,
      ], { encoding: 'utf8' }))
      recover('export', 'workspace.sqlite')
      assert.equal((await readFile(join(dir, 'history.json'), 'utf8')).includes(runtime.session.token), false)
      const preview = recover('preview', 'target.sqlite')
      assert.equal(preview.ready, true)
      assert.equal(preview.counts.volunteer_hours_decisions.insert, 3)
      assert.equal(recover('restore', 'target.sqlite', 'recovered.sqlite', preview.planSha256).restored, true)
      const recovery = await openGuestRuntime(join(dir, 'recovered.sqlite'), migrations)
      try {
        const fetch = path => recovery.fetch('https://dev.ovelle.org/api/v1/native' + group + path, {
          headers: { Authorization: `Bearer ${recovery.session.token}` },
        })
        const recoveredHours = await (await fetch(`/volunteer-hours/${submission.id}/history?${query}`)).json()
        assert.equal(recoveredHours.submission.state, 'approved')
        assert.equal(recoveredHours.submission.currentCheckOut, 165 * 60_000)
        assert.deepEqual(recoveredHours.decisions.map(row => [row.decision, row.approvedMinutes]),
          [['clarify', null], ['approve', 180], ['adjust', 165]])
        assert.equal(recoveredHours.decisions[0].response, 'No break was taken.')
        const reportResponse = await fetch(`/volunteer-participation-report?${query}&from=${startsAt - 1}&until=${endsAt + 1}&filter=all`)
        assert.equal(reportResponse.status, 200, await reportResponse.clone().text())
        const report = await reportResponse.json()
        assert.equal(report.totals.approvedMinutes, 165)
      } finally {
        recovery.close()
      }
    })

    const reopened = await openGuestRuntime(db, migrations)
    const directory = await reopened.fetch('https://dev.ovelle.org/api/v1/native/me/organizations', { headers: { Authorization: `Bearer ${reopened.session.token}` } })
    assert.equal(directory.status, 200)
    assert.equal((await directory.json()).organizations[0].name, 'Local group')
    const restored = await reopened.fetch(`https://dev.ovelle.org/api/v1/native/organizations/${organization.id}/volunteer-service-history?${query}`, { headers: { Authorization: `Bearer ${reopened.session.token}` } })
    assert.equal(restored.status, 200, await restored.clone().text())
    assert.ok((await restored.json()).records.some(item => item.submissionId === submission.id))
    const history = await reopened.fetch(`https://dev.ovelle.org/api/v1/native/organizations/${organization.id}/volunteer-hours/${submission.id}/history?${query}`, { headers: { Authorization: `Bearer ${reopened.session.token}` } })
    assert.equal(history.status, 200, await history.clone().text())
    const restoredHours = await history.json()
    assert.equal(restoredHours.submission.state, 'approved')
    assert.equal(restoredHours.submission.name, 'Local Volunteer Updated')
    assert.equal(restoredHours.submission.title, publishedEdit.title)
    assert.ok(restoredHours.decisions.some(item => item.decision === 'approve'))
    const documentUrl = `https://dev.ovelle.org/api/v1/native/organizations/${organization.id}${documentPath}`
    const restoredDocument = await reopened.fetch(`${documentUrl}/${version.id}?${query}`, { headers: { Authorization: `Bearer ${reopened.session.token}` } })
    assert.equal(restoredDocument.status, 200)
    assert.deepEqual(await restoredDocument.json(), { data: pdf })
    const restoredDocumentVersions = await reopened.fetch(`${documentUrl}?${query}`, { headers: { Authorization: `Bearer ${reopened.session.token}` } })
    const { versions } = await restoredDocumentVersions.json()
    assert.equal(versions[0].acknowledgementCount, 1)
    assert.equal(versions[0].id, version.id)
    reopened.close()
  } finally { await rm(dir, { recursive: true, force: true }) }
})
