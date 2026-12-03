import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'

const origin = 'https://ovelle.org'

// Keep packaged main's production-origin policy in the path. This loopback
// relay is only the test process's transport to the isolated Worker.
async function relayProductionWorker(runtime) {
  const server = createServer(async (request, response) => {
    try {
      const body = []
      for await (const chunk of request) body.push(chunk)
      const result = await runtime.dispatchFetch(origin + request.url, {
        method: request.method,
        headers: { ...request.headers, 'CF-Connecting-IP': '192.0.2.12' },
        ...(body.length ? { body: Buffer.concat(body) } : {}),
      })
      response.statusCode = result.status
      for (const [name, value] of result.headers) response.setHeader(name, value)
      response.end(Buffer.from(await result.arrayBuffer()))
    } catch {
      response.writeHead(500).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}

async function verifyVolunteerLifecycle(workspace) {
  const result = await workspace.evaluate(async () => {
    const api = window.ovelleWorkflow
    const organization = await api.request({
      operation: 'createOrganization',
      name: 'Production acceptance fixture',
      contactEmail: 'browser-fixture@example.test',
      timeZone: 'America/New_York',
      firstProgram: 'Food pantry',
      officeAddress: '1 Fixture St',
      firstEventAddress: '2 Fixture St',
      firstEventDescription: 'Acceptance workspace',
      firstEventBanner: null,
      idempotencyKey: 'production-desktop-organization',
    })
    const scope = { organizationId: organization.id, ...organization.initialScope }
    let sequence = 0
    const write = async (operation, fields) => {
      try {
        return await api.request({
          operation, ...scope, ...fields, idempotencyKey: 'production-desktop-lifecycle-' + ++sequence,
        })
      } catch (error) {
        throw new Error(operation + ' failed: ' + error.message)
      }
    }
    const startsAt = Math.floor(Date.now() / 60_000) * 60_000 + 60_000
    const endsAt = startsAt + 3_600_000
    const occurrence = await write('createOccurrence', { title: 'Pantry shift', startsAt, endsAt, capacity: 1 })
    const role = await write('createRole', { occurrenceId: occurrence.id, name: 'Pantry volunteer', capacity: 1 })
    await write('publishOccurrence', { occurrenceId: occurrence.id })
    const person = await write('createVolunteer', { displayName: 'Synthetic Volunteer' })
    const identity = { occurrenceId: occurrence.id, roleId: role.id, personId: person.id }
    await write('openReadiness', identity)
    await write('decideReadiness', { ...identity, state: 'ready', evidenceNote: 'Verified in acceptance' })
    const assignment = await write('assign', identity)
    await write('checkIn', { assignmentId: assignment.id })
    await write('checkOut', { assignmentId: assignment.id })
    const submission = await write('submitHours', { assignmentId: assignment.id, startAt: startsAt, endAt: endsAt, breakMinutes: 15 })
    const before = await api.request({ operation: 'serviceHistory', ...scope, personId: person.id })
    await write('reviewHours', { submissionId: submission.id, decision: 'approve', approvedMinutes: 45, reason: null })
    const after = await api.request({ operation: 'serviceHistory', ...scope, personId: person.id })
    const roster = await api.request({ operation: 'roster', ...scope, occurrenceId: occurrence.id })
    return { before, after, roster, person }
  })
  assert.deepEqual(result.before.records, [])
  assert.equal(result.after.records.length, 1)
  assert.equal(result.after.records[0].name, 'Synthetic Volunteer')
  assert.equal(result.after.records[0].approvedMinutes, 45)
  assert.equal(result.roster.volunteers.length, 1)
  assert.equal(result.roster.volunteers[0].name, 'Synthetic Volunteer')
  assert.equal(result.roster.volunteers[0].presence, 'departed')
}

/** A new Chromium password account and step-up flow connect to the real
 * production-configured Electron main, preload and loopback handoff. */
export async function verifyProductionDesktopLifecycle(runtime, context) {
  const server = await relayProductionWorker(runtime)
  const userData = await mkdtemp(join(tmpdir(), 'ovelle-production-acceptance-'))
  const approvalPage = await context.newPage()
  approvalPage.setDefaultTimeout(15_000)
  let app
  try {
    app = await _electron.launch({
      executablePath: createRequire(import.meta.url)('electron'),
      args: [fileURLToPath(new URL('../apps/desktop/out/main/index.js', import.meta.url)), `--user-data-dir=${userData}`, '--disable-gpu'],
    })
    const workspace = await app.firstWindow()
    workspace.setDefaultTimeout(15_000)
    await workspace.waitForFunction(() => Boolean(window.ovelleWorkflow))
    await app.evaluate(({ app, shell }, { transport, origin }) => {
      const localFetch = globalThis.fetch
      globalThis.fetch = (input, init) => {
        const url = new URL(String(input))
        if (url.origin !== origin) throw new Error('Unexpected desktop account origin')
        return localFetch(transport + url.pathname + url.search, init)
      }
      app.on('browser-window-created', (_event, window) => {
        if (!window.getParentWindow()) return
        window.webContents.session.protocol.handle('https', request => {
          const url = new URL(request.url)
          if (url.origin !== origin || url.pathname !== '/desktop/authorize') return new Response(null, { status: 404 })
          return new Response('<a href="/desktop/provider-browser" target="_blank">Continue in browser</a>', {
            headers: { 'Content-Type': 'text/html' },
          })
        })
      })
      shell.openExternal = async value => { globalThis.fixtureApprovalUrl = value }
    }, { transport: `http://127.0.0.1:${server.address().port}`, origin })

    // Read the URL captured by the instrumented native opener, then open it in
    // the Chromium context that completed the real browser sign-in flow.
    const modalOpened = app.waitForEvent('window')
    const signIn = workspace.evaluate(() => window.ovelleWorkflow.signIn())
    void signIn.catch(() => {})
    const modal = await modalOpened
    await modal.getByRole('link', { name: 'Continue in browser' }).click()
    let approvalUrl
    const deadline = Date.now() + 15_000
    while (!approvalUrl && Date.now() < deadline) {
      approvalUrl = await app.evaluate(() => globalThis.fixtureApprovalUrl)
      if (!approvalUrl) await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.ok(approvalUrl && new URL(approvalUrl).origin === origin, 'Expected production desktop approval URL')
    await approvalPage.goto(approvalUrl)
    await approvalPage.getByRole('button', { name: 'Approve device' }).click()
    await approvalPage.getByRole('heading', { name: 'Signed in to Ovelle' }).waitFor()
    assert.match(approvalPage.url(), /^http:\/\/127\.0\.0\.1:\d+\/ovelle-auth\/callback/)
    assert.equal(await approvalPage.getByRole('link', { name: 'Open Ovelle' }).getAttribute('href'), 'ovelle://open')
    await signIn
    assert.deepEqual(await workspace.evaluate(() => window.ovelleWorkflow.request({ operation: 'accountProfile' })), {
      displayName: 'Browser Fixture', email: 'browser-fixture@example.test',
    })
    await assert.rejects(workspace.evaluate(() => window.ovelleWorkflow.request({ operation: 'organization', organizationId: 'preserved-private-org' })), /access denied/)
    await verifyVolunteerLifecycle(workspace)
    await workspace.evaluate(() => window.ovelleWorkflow.signOut())
    assert.equal((await workspace.evaluate(() => window.ovelleWorkflow.status())).signedIn, false)
    console.log('PRODUCTION_DESKTOP_LIFECYCLE_VERIFIED: Chromium password sign-in and test passkey, real Electron loopback approval and scoped volunteer lifecycle, 45 approved minutes, native sign-out; isolated Worker and synthetic data')
  } finally {
    await approvalPage.close()
    await app?.close()
    server.closeAllConnections()
    server.close()
    await rm(userData, { recursive: true, force: true })
  }
}
