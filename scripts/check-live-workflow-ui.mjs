import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { fillOvelleDateTime } from './fill-ovelle-date-time.mjs'

// Fixture bridge proves renderer sequencing, not deployed service or real sign-in.
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    window.fixtureCalls = []
    window.fixtureDraft = null
    window.fixtureRoles = []
    window.fixtureCriteria = []
    window.ovelleWorkflow = {
      status: async () => ({ signedIn: true }),
      signIn: async () => ({ signedIn: true }),
      signOut: async () => ({ revoked: true, localCleared: true }),
      request: async input => {
        window.fixtureCalls.push(input)
        switch (input.operation) {
          case 'organizations': return { organizations: [{ id: 'org', name: 'Org' }], nextCursor: null }
          case 'programs': return { programs: [{ id: 'p', name: 'Program' }] }
          case 'locations': return { locations: [{ id: 'l', name: 'Location' }] }
          case 'eventDrafts': return { events: [] }
          case 'schedule': return { occurrences: [{ id: 's', title: 'Shift', startsAt: 1800010800000, endsAt: 1800014400000, status: 'published', canEdit: 1, canMove: 0, capacity: 2, assigned: 1, held: 0 }, ...(window.fixtureDraft ? [window.fixtureDraft] : [])], nextCursor: null }
          case 'createOccurrence': window.fixtureDraft = { id: 'draft', title: input.title, startsAt: input.startsAt, endsAt: input.endsAt, capacity: input.capacity, assigned: 0, held: 0, status: 'draft' }; return { id: 'draft' }
          case 'occurrence': return { occurrence: { id: 's', title: 'Shift', startsAt: 1800010800000, endsAt: 1800014400000, status: 'published', capacity: 2, assigned: 1, held: 0, eventAddress: '128 Market St', eventDescription: 'Pack groceries' }, roles: window.fixtureRoles, criteria: window.fixtureCriteria, truncated: false, criteriaTruncated: false }
          case 'createRole': window.fixtureRoles.push({ id: 'role', name: input.name, capacity: input.capacity }); return { id: 'role' }
          case 'createCriterion': window.fixtureCriteria.push({ id: 'criterion', roleId: input.roleId, name: input.name }); return { id: 'criterion' }
          case 'publishOccurrence': window.fixtureDraft.status = 'published'; return { id: 'draft', status: 'published' }
          case 'roster': { if (window.fixtureRosterDenied) throw Error('Not permitted'); const checkedIn = window.fixtureCalls.some(call => call.operation === 'checkIn'); return { volunteers: [{ assignmentId: 'a', name: 'Avery', role: 'Volunteer', readiness: checkedIn ? 'blocked' : 'ready', presence: window.fixtureCalls.some(call => call.operation === 'checkOut') ? 'departed' : checkedIn ? 'on_site' : 'expected' }], nextCursor: null } }
          case 'volunteers': return { volunteers: [{ id: 'person', displayName: 'Avery' }, ...(window.fixtureCalls.some(call => call.operation === 'createVolunteer') ? [{ id: 'new-person', displayName: 'Jordan' }] : [])], truncated: false }
          case 'volunteer': return { id: input.personId, displayName: input.personId === 'new-person' ? 'Jordan' : 'Avery' }
          case 'serviceHistory': return { records: [], nextCursor: null }
          case 'searchVolunteers': return { volunteers: input.search.toLowerCase() === 'avery' ? [{ id: 'person', displayName: 'Avery' }] : [], truncated: false, nextCursor: null }
          case 'createVolunteer': return { id: 'new-person' }
          case 'openReadiness': if (window.fixtureCalls.filter(call => call.operation === 'openReadiness').length === 1) throw Error('Workflow service unavailable'); return { status: 'pending' }
          case 'assign': return { id: 'assignment' }
          case 'checkIn': return {}
          case 'checkOut': return {}
          case 'submitHours': if (window.fixtureCalls.filter(call => call.operation === 'submitHours').length === 1) throw Error('Connection lost'); await new Promise(resolve => setTimeout(resolve, 300)); return { id: 'submission' }
          case 'waitlist': { if (window.fixtureWaitlistDenied) throw Error('Not permitted'); const offered = window.fixtureCalls.some(call => call.operation === 'offerWaitlist'); return { entries: [{ id: 'w', name: 'Morgan', role: 'Volunteer', readiness: 'ready', state: offered ? 'offered' : 'waiting', offerId: offered ? 'offer' : null, offerExpiresAt: offered ? Date.now() + 86400000 : null }], nextCursor: null } }
          case 'offerWaitlist': return { id: 'offer' }
          case 'confirmOffer': return { id: 'assignment' }
          case 'hours': if (window.fixtureCalls.some(call => call.operation === 'submitHours')) { window.hoursRefreshing = true; await new Promise(resolve => setTimeout(resolve, 300)); window.hoursRefreshing = false }; return { submissions: [{ id: 'h', name: 'Avery', title: 'Shift', state: 'pending', startAt: 0, endAt: 3600000, breakMinutes: 0, checkedInAt: 0, checkedOutAt: 3600000 }, { id: 'h2', name: 'Blair', title: 'Packing', state: 'pending', startAt: 0, endAt: 7200000, breakMinutes: 0, checkedInAt: 0, checkedOutAt: 7200000 }], nextCursor: null }
          case 'hoursHistory': return { decisions: [], nextCursor: null }
          case 'reviewHours': return { id: 'd' }
          case 'readiness': return { cases: [{ occurrenceId: 's', roleId: 'role', personId: 'person', name: 'Avery', role: 'Volunteer', title: 'Shift', state: window.fixtureCalls.some(call => call.operation === 'decideReadiness') ? 'ready' : 'pending', latestDecisionId: null }], nextCursor: null }
          case 'criterionEvidence': return { criteria: [{ id: 'c', name: 'Waiver', evidenceId: null, state: 'verified', validUntil: null, note: null }], truncated: false }
          case 'decideReadiness': return { id: 'decision' }
          case 'recordEvidence': if (window.fixtureCalls.filter(call => call.operation === 'recordEvidence').length === 1) throw Error('Connection lost'); return { id: 'evidence' }
          default: throw Error(`Unexpected operation: ${input.operation}`)
        }
      },
    }
  })
  async function checkWidths() {
    for (const width of [320, 640, 1100, 1440]) {
      await page.setViewportSize({ width, height: 850 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, `horizontal overflow at ${width}px`)
    }
    await page.setViewportSize({ width: 1100, height: 850 })
  }
  await page.goto(process.env.OVELLE_DESKTOP_PREVIEW_URL || 'http://127.0.0.1:5175/', { waitUntil: 'networkidle' })
  const openPage = name => page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('button', { name, exact: true }).click()
  await openPage('Schedule')
  await page.getByRole('button', { name: 'Opportunities', exact: true }).click()
  await page.getByRole('heading', { name: 'Information and location' }).waitFor()
  await page.getByText('Pack groceries').waitFor()
  assert.match(await page.locator('.opportunity-drawer').innerText(), /128 Market St/)
  assert.equal(await page.getByRole('button', { name: 'Shift', exact: true }).getAttribute('aria-expanded'), 'true')
  await checkWidths()
  const upcomingQuery = (await page.evaluate(() => window.fixtureCalls)).filter(call => call.operation === 'schedule').at(-1)
  assert.ok(Math.abs(upcomingQuery.from - Date.now()) < 60000, 'upcoming list excludes completed shifts')
  if (process.env.OVELLE_OPPORTUNITIES_CAPTURE) await page.screenshot({ path: process.env.OVELLE_OPPORTUNITIES_CAPTURE, fullPage: true })
  await page.getByRole('button', { name: 'Shift details', exact: true }).click()
  await page.getByRole('dialog', { name: 'Edit shift' }).getByText('Dates and times are locked', { exact: false }).waitFor()
  await page.getByRole('dialog', { name: 'Edit shift' }).getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Add volunteers', exact: true }).click()
  await page.getByRole('button', { name: 'Done adding' }).waitFor()
  await page.getByRole('button', { name: 'Calendar', exact: true }).click()
  await page.getByRole('button', { name: 'Agenda', exact: true }).click()
  await page.getByRole('button', { name: 'New shift', exact: true }).click()
  await checkWidths()
  await page.getByLabel('Title', { exact: true }).fill('New shift')
  await fillOvelleDateTime(page, 'Start', '2027-01-10T10:00')
  await fillOvelleDateTime(page, 'End', '2027-01-10T12:00')
  await page.getByLabel('Capacity', { exact: true }).fill('2')
  await page.getByRole('button', { name: 'Create draft' }).click()
  await page.getByRole('dialog', { name: 'Edit shift draft' }).waitFor()
  await page.getByLabel('Role name').fill('Packer')
  await page.getByRole('button', { name: 'Add role' }).click()
  await page.getByLabel('Role for requirement').selectOption('role')
  await page.getByLabel('Requirement name').fill('Safety briefing')
  await page.getByRole('button', { name: 'Add requirement' }).click()
  await page.getByText('Safety briefing', { exact: false }).waitFor()
  await page.getByRole('button', { name: 'Review publication' }).click()
  assert.equal((await page.evaluate(() => window.fixtureCalls)).filter(call => call.operation === 'publishOccurrence').length, 0)
  await page.getByRole('button', { name: 'Confirm publication' }).click()
  await page.waitForFunction(() => window.fixtureCalls.some(call => call.operation === 'publishOccurrence'))
  await openPage('Schedule')
  await page.getByRole('button', { name: 'Agenda', exact: true }).click()
  await page.getByRole('button', { name: 'Shift', exact: true }).click()
  await page.getByRole('dialog', { name: 'Edit shift' }).getByRole('button', { name: 'Roster', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: 'Coverage', exact: true }).count(), 0)
  assert.equal(await page.getByRole('columnheader', { name: 'Volunteer' }).count(), 1)
  assert.equal(await page.getByRole('heading', { name: 'Coverage and waitlist' }).count(), 0)
  assert.equal(await page.getByRole('heading', { name: 'Assignment requirements' }).count(), 0)
  if (process.env.OVELLE_ROSTER_CAPTURE) await page.screenshot({ path: process.env.OVELLE_ROSTER_CAPTURE, fullPage: true })
  await page.evaluate(() => { window.fixtureRosterDenied = true })
  await page.getByRole('button', { name: 'Calendar', exact: true }).click()
  await page.getByRole('button', { name: 'Day-of roster', exact: true }).click()
  await page.getByText('The roster could not be loaded. Check access and try again.').waitFor()
  await page.evaluate(() => { window.fixtureRosterDenied = false })
  await page.getByRole('button', { name: 'Retry roster' }).click()
  await page.getByRole('rowheader', { name: 'Avery' }).waitFor()
  await page.getByRole('button', { name: 'Schedule' }).click()
  await page.getByRole('button', { name: 'Shift', exact: true }).click()
  await page.getByRole('dialog', { name: 'Edit shift' }).getByRole('button', { name: 'Roster', exact: true }).click()
  await checkWidths()
  await page.getByRole('button', { name: 'Check in' }).click()
  await page.getByRole('button', { name: 'Check out' }).click()
  await page.waitForFunction(() => window.fixtureCalls.some(call => call.operation === 'checkOut'))
  await page.getByRole('button', { name: 'Submit hours' }).click()
  await fillOvelleDateTime(page, 'Hours start', '2026-01-01T00:00')
  await fillOvelleDateTime(page, 'Hours end', '2026-01-01T12:00')
  assert.equal(await page.getByLabel('Hours start time').inputValue(), '12:00 AM')
  assert.equal(await page.getByLabel('Hours end time').inputValue(), '12:00 PM')
  await page.getByText('12 h', { exact: false }).waitFor()
  await page.getByLabel('Hours start time').fill('04:00')
  assert.equal(await page.getByRole('button', { name: 'Review submission' }).isDisabled(), true, 'AM or PM is required')
  await fillOvelleDateTime(page, 'Hours start', '2026-01-01T16:00')
  await fillOvelleDateTime(page, 'Hours end', '2026-01-01T18:00')
  assert.equal(await page.getByLabel('Hours start time').inputValue(), '4:00 PM')
  assert.equal(await page.getByLabel('Hours end time').inputValue(), '6:00 PM')
  assert.equal(await page.getByRole('button', { name: 'Review submission' }).isEnabled(), true)
  if (process.env.OVELLE_HOURS_CAPTURE) await page.screenshot({ path: process.env.OVELLE_HOURS_CAPTURE })
  await page.getByLabel('Unpaid break minutes').fill('')
  assert.equal(await page.getByRole('button', { name: 'Review submission' }).isDisabled(), true)
  await page.getByLabel('Unpaid break minutes').fill('15')
  await checkWidths()
  await page.getByRole('button', { name: 'Review submission' }).click()
  let confirmation = page.getByRole('dialog', { name: 'Confirm hours submission' })
  await confirmation.waitFor()
  assert.equal(await page.locator('dialog[open]').count(), 2)
  await confirmation.getByRole('button', { name: 'Back' }).click()
  await confirmation.waitFor({ state: 'detached' })
  assert.equal(await page.getByRole('dialog', { name: 'Submit hours for Avery' }).count(), 1)
  await page.getByRole('button', { name: 'Review submission' }).click()
  confirmation = page.getByRole('dialog', { name: 'Confirm hours submission' })
  assert.equal((await page.evaluate(() => window.fixtureCalls)).filter(call => call.operation === 'submitHours').length, 0)
  await confirmation.getByRole('button', { name: 'Confirm submission' }).click()
  await confirmation.getByRole('alert').waitFor()
  await confirmation.getByRole('button', { name: 'Retry submission' }).click()
  await page.waitForFunction(() => window.fixtureCalls.filter(call => call.operation === 'submitHours').length === 2)
  const hourAttempts = (await page.evaluate(() => window.fixtureCalls)).filter(call => call.operation === 'submitHours')
  assert.equal(hourAttempts[0].idempotencyKey, hourAttempts[1].idempotencyKey)
  assert.equal(await confirmation.getByRole('button', { name: 'Retry submission' }).isDisabled(), true)
  await confirmation.waitFor({ state: 'detached' })
  assert.equal(await page.locator('dialog[open]').count(), 0)
  const submitted = (await page.evaluate(() => window.fixtureCalls)).find(call => call.operation === 'submitHours')
  assert.equal(submitted.breakMinutes, 15); assert.equal(submitted.endAt - submitted.startAt, 120 * 60000)
  await openPage('Schedule')
  await page.getByRole('button', { name: 'Day-of roster', exact: true }).click()
  await page.getByRole('button', { name: 'Add volunteer', exact: true }).click()
  await page.getByRole('combobox', { name: 'Volunteer', exact: true }).fill('A')
  await page.getByText('Type at least 2 characters').waitFor()
  assert.equal((await page.evaluate(() => window.fixtureCalls)).some(call => call.operation === 'searchVolunteers' && call.search === 'A'), false)
  await page.getByRole('combobox', { name: 'Volunteer', exact: true }).fill('Avery')
  await page.waitForFunction(() => window.fixtureCalls.some(call => call.operation === 'searchVolunteers' && call.search === 'Avery'))
  await page.getByRole('option', { name: 'Avery', exact: true }).waitFor()
  if (process.env.OVELLE_VOLUNTEER_CAPTURE) await page.screenshot({ path: process.env.OVELLE_VOLUNTEER_CAPTURE })
  await page.getByRole('combobox', { name: 'Volunteer', exact: true }).press('Escape')
  await page.getByRole('button', { name: 'New volunteer', exact: true }).click()
  await page.getByLabel('Volunteer name').fill('Jordan')
  await page.getByRole('button', { name: 'Search existing volunteers' }).click()
  await page.getByText('No matches found in this scope.').waitFor()
  await page.getByRole('button', { name: 'Review new volunteer' }).click()
  assert.equal((await page.evaluate(() => window.fixtureCalls)).filter(call => call.operation === 'createVolunteer').length, 0)
  await page.getByRole('button', { name: 'Confirm new volunteer' }).click()
  const volunteerSelect = page.getByRole('combobox', { name: 'Volunteer', exact: true })
  await volunteerSelect.waitFor()
  assert.equal(await volunteerSelect.inputValue(), 'Jordan')
  await volunteerSelect.fill('Avery')
  await page.waitForFunction(() => window.fixtureCalls.filter(call => call.operation === 'searchVolunteers' && call.search === 'Avery').length >= 2)
  await page.getByRole('option', { name: 'Avery', exact: true }).waitFor()
  await volunteerSelect.press('ArrowDown')
  await volunteerSelect.press('Enter')
  await page.getByRole('combobox', { name: 'Role', exact: true }).click()
  await page.getByRole('option', { name: 'Packer', exact: true }).click()
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('button', { name: 'Retry save' }).click()
  await page.waitForFunction(() => window.fixtureCalls.filter(call => call.operation === 'openReadiness').length === 2)
  const opens = (await page.evaluate(() => window.fixtureCalls)).filter(call => call.operation === 'openReadiness')
  assert.equal(opens[0].idempotencyKey, opens[1].idempotencyKey)
  await page.getByRole('heading', { name: 'Review Avery' }).waitFor()
  await checkWidths()
  await page.getByRole('button', { name: 'Record evidence for Waiver' }).click()
  await fillOvelleDateTime(page, 'Valid from', '2026-01-01T10:00')
  await page.getByLabel('Evidence note').fill('Reviewed waiver')
  await page.getByRole('button', { name: 'Review evidence' }).click()
  assert.equal((await page.evaluate(() => window.fixtureCalls)).filter(call => call.operation === 'recordEvidence').length, 0)
  await page.getByRole('button', { name: 'Confirm evidence' }).click()
  await page.getByRole('button', { name: 'Retry evidence' }).click()
  await page.waitForFunction(() => window.fixtureCalls.filter(call => call.operation === 'recordEvidence').length === 2)
  const attempts = (await page.evaluate(() => window.fixtureCalls)).filter(call => call.operation === 'recordEvidence')
  assert.equal(attempts[0].idempotencyKey, attempts[1].idempotencyKey)
  const evidence = (await page.evaluate(() => window.fixtureCalls)).find(call => call.operation === 'recordEvidence')
  assert.equal(evidence.expectedEvidenceId, null); assert.equal(evidence.criterionId, 'c')
  await page.getByLabel('Review note').fill('Evidence reviewed')
  await page.getByRole('button', { name: 'Review ready decision' }).click()
  assert.equal((await page.evaluate(() => window.fixtureCalls)).filter(call => call.operation === 'decideReadiness').length, 0)
  await page.getByRole('button', { name: 'Confirm decision' }).click()
  await page.waitForFunction(() => window.fixtureCalls.some(call => call.operation === 'decideReadiness'))
  await page.getByRole('button', { name: 'Review assignment' }).click()
  assert.equal((await page.evaluate(() => window.fixtureCalls)).filter(call => call.operation === 'assign').length, 0)
  await page.getByRole('button', { name: 'Confirm assignment' }).click()
  await page.waitForFunction(() => window.fixtureCalls.some(call => call.operation === 'assign'))
  await openPage('Service hours')
  const blairRow = page.locator('.workspace-hours .workspace-record-list li').filter({ hasText: 'Blair' })
  const blairDetails = await blairRow.locator('.ov-record-details').boundingBox()
  await page.mouse.click(blairDetails.x + blairDetails.width / 2, blairDetails.y + blairDetails.height / 2)
  await page.getByRole('heading', { name: 'Blair' }).waitFor()
  const averyRow = page.locator('.workspace-hours .workspace-record-list li').filter({ hasText: 'Avery' })
  const averyLeading = await averyRow.locator('.ov-record-leading').boundingBox()
  await page.mouse.click(averyLeading.x + averyLeading.width / 2, averyLeading.y + averyLeading.height / 2)
  await page.getByRole('heading', { name: 'Avery' }).waitFor()
  await page.getByRole('button', { name: 'Blair', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: 'Blair' }).waitFor()
  await page.getByRole('button', { name: 'Avery', exact: true }).click()
  await checkWidths()
  await page.getByRole('button', { name: 'Approve hours', exact: true }).click()
  assert.equal((await page.evaluate(() => window.fixtureCalls)).filter(call => call.operation === 'reviewHours').length, 0)
  await page.getByRole('button', { name: 'Confirm approval' }).click()
  await page.waitForFunction(() => window.fixtureCalls.some(call => call.operation === 'reviewHours'))
  const decision = (await page.evaluate(() => window.fixtureCalls)).find(call => call.operation === 'reviewHours')
  assert.equal(decision.organizationId, 'org'); assert.equal(decision.approvedMinutes, 60)
  await openPage('Volunteers')
  const listView = page.getByRole('radio', { name: 'List', exact: true })
  const cardView = page.getByRole('radio', { name: 'Cards', exact: true })
  assert.equal(await listView.isChecked(), true)
  await listView.focus()
  await page.keyboard.press('ArrowRight')
  assert.equal(await cardView.isChecked(), true)
  await page.keyboard.press('ArrowLeft')
  assert.equal(await listView.isChecked(), true)
  if (process.env.OVELLE_DIRECTORY_CAPTURE) await page.screenshot({ path: process.env.OVELLE_DIRECTORY_CAPTURE })
  const directory = page.getByRole('list', { name: 'Volunteer directory' })
  const directoryRow = directory.getByRole('listitem').filter({ hasText: 'Avery' }).locator('.ov-record-row')
  const listBounds = await directoryRow.boundingBox()
  await page.mouse.click(listBounds.x + listBounds.width - 12, listBounds.y + listBounds.height / 2)
  await page.getByRole('heading', { name: 'Avery', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await page.getByRole('radio', { name: 'Cards', exact: true }).check()
  assert.equal(await page.getByRole('radio', { name: 'Cards', exact: true }).isChecked(), true)
  const card = directory.getByRole('listitem').filter({ hasText: 'Avery' }).locator('.ov-record-row')
  const cardBounds = await card.boundingBox()
  await page.mouse.click(cardBounds.x + cardBounds.width - 12, cardBounds.y + cardBounds.height / 2)
  await page.getByRole('heading', { name: 'Avery', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await directory.getByRole('button', { name: 'Avery', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: 'Avery', exact: true }).waitFor()
  assert.deepEqual(errors, [])
  const newAccount = await browser.newPage({ viewport: { width: 640, height: 850 } })
  await newAccount.addInitScript(() => {
    window.setupCalls = []
    window.ovelleWorkflow = { status: async () => ({ signedIn: true }), request: async input => {
      window.setupCalls.push(input)
      if (input.operation === 'organizations') return { organizations: window.setupCalls.some(call => call.operation === 'createOrganization') ? [{ id: 'new-org', name: 'New organization' }] : [], nextCursor: null }
      if (input.operation === 'createOrganization') return { id: 'new-org', name: input.name }
      if (input.operation === 'programs') return { programs: [{id: 'program', name: 'Food pantry'}] }
      if (input.operation === 'locations') return { locations: [] }
      if (input.operation === 'createLocation') {
        if (window.setupCalls.filter(call => call.operation === 'createLocation').length === 1) throw Error('Response lost')
        return { id: 'service-location', name: input.name }
      }
      if (input.operation === 'schedule') return { occurrences: [], nextCursor: null }
      if (input.operation === 'hours') return { submissions: [], nextCursor: null }
      throw Error('Unexpected request')
    } }
  })
  await newAccount.goto(process.env.OVELLE_DESKTOP_PREVIEW_URL || 'http://127.0.0.1:5175/', { waitUntil: 'networkidle' })
  await newAccount.getByRole('heading', { name: 'Create your organization', exact: true }).waitFor()
  await newAccount.getByLabel('Organization name').fill('New organization')
  await newAccount.getByLabel('Organization contact email').fill('team@example.test')
  await newAccount.route('https://photon.komoot.io/api/**', route => route.abort())
  await newAccount.getByLabel('Home office address').fill('123 Main Street')
  await newAccount.getByRole('button', { name: 'Continue', exact: true }).click()
  await newAccount.getByLabel('Program title').fill('Food pantry')
  await newAccount.getByLabel('Event address').fill('2 Event Street')
  await newAccount.getByRole('button', { name: 'Review details' }).click()
  assert.equal((await newAccount.evaluate(() => window.setupCalls)).filter(call => call.operation === 'createOrganization').length, 0)
  await newAccount.getByRole('button', { name: 'Create organization', exact: true }).click()
  await newAccount.locator('header.workflow-topbar').getByText('New organization', { exact: true }).waitFor()
  await newAccount.getByRole('heading', { name: 'Today', exact: true }).waitFor()
  const created = (await newAccount.evaluate(() => window.setupCalls)).find(call => call.operation === 'createOrganization')
  assert.equal(created.firstProgram, 'Food pantry'); assert.equal(created.timeZone, await newAccount.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)); assert.equal(created.officeAddress, '123 Main Street')
  await newAccount.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('button', { name: 'Schedule', exact: true }).click()
  await newAccount.getByLabel('Service location name').fill('Community pantry')
  await newAccount.getByRole('button', { name: 'Add location', exact: true }).click()
  await newAccount.getByRole('button', { name: 'Retry adding location' }).click()
  await newAccount.waitForFunction(() => window.setupCalls.filter(call => call.operation === 'createLocation').length === 2)
  const locations = (await newAccount.evaluate(() => window.setupCalls)).filter(call => call.operation === 'createLocation')
  assert.equal(locations[0].idempotencyKey, locations[1].idempotencyKey)
  assert.equal(locations[1].name, 'Community pantry')
  await newAccount.close()
  const unavailable = await browser.newPage()
  await unavailable.addInitScript(() => { window.ovelleWorkflow = { status: async () => { throw Error('No handler') } } })
  await unavailable.goto(process.env.OVELLE_DESKTOP_PREVIEW_URL || 'http://127.0.0.1:5175/', { waitUntil: 'networkidle' })
  await unavailable.getByRole('heading', { name: 'Native connection unavailable' }).waitFor()
  assert.equal(await unavailable.getByRole('button', { name: 'Sign in' }).count(), 0)
  await unavailable.close()
  console.log('Live workflow renderer: scoped fixture data, check-in and explicit approval confirmation passed.')
} finally { await browser.close() }
