import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'

// Fixture data exercises page composition and scope switching without writing workspace data.
const browser = await chromium.launch()
try {
  // A multi-site workspace exposes different controls in different places,
  // but all pages still request records for the same selected dataset.
  const filters = await browser.newPage({ viewport: { width: 1200, height: 780 }, reducedMotion: 'reduce' })
  await filters.addInitScript(() => {
    const organizations = [{ id: 'river', name: 'Riverkeepers' }, { id: 'harbor', name: 'Harbor Neighbors' }]
    const programs = [{ id: 'cleanup', name: 'River Cleanup' }, { id: 'education', name: 'Water Education' }]
    const locations = [{ id: 'riverside', name: 'Riverside Park' }, { id: 'north', name: 'North Landing' }]
    localStorage.setItem('ovelle:scope:river', JSON.stringify({ programId: 'cleanup', locationId: 'riverside' }))
    window.filterRequests = []
    window.ovelleWorkflow = { status: async () => ({ signedIn: true }), request: async input => {
      window.filterRequests.push(input)
      const startsAt = Date.now() + 3_600_000
      const occurrence = { id: 'cleanup-1', title: input.locationId === 'north' ? 'North Landing litter pickup' : 'Riverside cleanup',
        startsAt, endsAt: startsAt + 7_200_000, capacity: 12, assigned: 8, held: 0, status: 'published' }
      switch (input.operation) {
        case 'organizations': return { organizations, nextCursor: null }
        case 'programs': return { programs: input.organizationId === 'river' ? programs : [{ id: 'care', name: 'Neighborhood Care' }] }
        case 'locations': return { locations: input.programId === 'cleanup' ? locations
          : input.programId === 'education' ? [{ id: 'museum', name: 'Water Museum' }] : [{ id: 'harbor-hall', name: 'Harbor Hall' }] }
        case 'schedule': return { occurrences: [occurrence], nextCursor: null }
        case 'eventDrafts': return { events: [] }
        case 'hours': return { submissions: [{ id: 'h', name: 'Avery Chen', title: occurrence.title, state: 'pending',
          startAt: startsAt, endAt: startsAt + 7_200_000, breakMinutes: 0, checkedInAt: null, checkedOutAt: null }], nextCursor: null }
        case 'hoursHistory': return { decisions: [], nextCursor: null }
        case 'volunteers': return { volunteers: (input.locationId === 'north' ? ['Morgan Reed'] : ['Avery Chen', 'Jordan Lee']).map(displayName => ({ id: displayName, displayName })), nextCursor: null }
        case 'readiness': return { cases: [], nextCursor: null }
        case 'occurrence': return { occurrence }
        case 'roster': return { volunteers: [{ assignmentId: 'a', name: 'Avery Chen', role: 'Trail lead', readiness: 'ready', presence: 'on_site' }], nextCursor: null }
        default: throw Error(`Unexpected operation: ${input.operation}`)
      }
    } }
  })
  await filters.goto(process.env.OVELLE_DESKTOP_PREVIEW_URL || 'http://127.0.0.1:5175/', { waitUntil: 'networkidle' })
  const organization = filters.getByRole('combobox', { name: 'Organization', exact: true })
  const context = filters.getByRole('group', { name: 'Program and service location', exact: true })
  const openFilterPage = name => filters.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('button', { name, exact: true }).click()
  const artifacts = process.env.OVELLE_FILTER_SCREENSHOTS
  if (artifacts) await mkdir(artifacts, { recursive: true })
  async function capture(name) {
    for (const width of [1920, 1200, 640, 320]) {
      await filters.setViewportSize({ width, height: width === 1920 ? 1080 : 780 })
      await filters.mouse.move(width - 1, 0)
      await filters.evaluate(() => document.fonts.ready)
      const overflow = await filters.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      if (overflow > 0) {
        if (artifacts) await filters.screenshot({ path: join(artifacts, `${name}-${width}-overflow.png`) })
        const outsideViewport = await filters.evaluate(() => [...document.querySelectorAll('main *')]
          .filter(node => node.getBoundingClientRect().right > innerWidth + 1).slice(0, 12)
          .map(node => `${node.tagName}.${node.className} at ${node.getBoundingClientRect().right.toFixed()}`))
        assert.fail(`${name} overflows by ${overflow}px at ${width}px: ${outsideViewport.join(', ')}`)
      }
      if (width >= 640 && await context.getByRole('combobox').count() === 2) {
        const [first, second] = await Promise.all((await context.getByRole('combobox').all()).map(field => field.boundingBox()))
        assert.ok(Math.abs(first.y - second.y) <= 1 && first.x < second.x, `${name} selectors should share a row at ${width}px`)
      }
      if (artifacts && width !== 320) await filters.screenshot({ path: join(artifacts, `${name}-${width}.png`) })
    }
    await filters.setViewportSize({ width: 1200, height: 780 })
  }
  await filters.locator('header.workflow-topbar').getByRole('combobox', { name: 'Organization', exact: true }).waitFor()
  await organization.focus()
  await organization.press('ArrowDown')
  await organization.press('Escape')
  assert.equal(await organization.getAttribute('aria-expanded'), 'false')
  await organization.press('Enter')
  await filters.getByRole('option', { name: 'Riverkeepers', exact: true }).click()
  await filters.getByRole('heading', { name: 'Riverside cleanup', exact: true }).waitFor()
  assert.equal(await filters.locator('.workspace-today-context').getByRole('group').count(), 1)
  await capture('today')
  await openFilterPage('Volunteers')
  await filters.getByRole('list', { name: 'Volunteer directory' }).getByText('Avery Chen').waitFor()
  assert.equal(await filters.locator('.workspace-directory-toolbar').getByRole('group', { name: 'Program and service location' }).count(), 1)
  await capture('volunteers')
  const location = context.getByRole('combobox', { name: 'Service location', exact: true })
  await location.focus()
  await location.press('ArrowDown')
  await location.press('End')
  await location.press('Enter')
  await filters.getByRole('list', { name: 'Volunteer directory' }).getByText('Morgan Reed').waitFor()
  assert.equal(await location.evaluate(node => node === document.activeElement), true)
  assert.equal(await filters.getByRole('list', { name: 'Volunteer directory' }).getByText('Avery Chen').count(), 0)
  await filters.waitForFunction(() => window.filterRequests.some(request => request.operation === 'volunteers' &&
    request.organizationId === 'river' && request.programId === 'cleanup' && request.locationId === 'north'))
  await openFilterPage('Schedule')
  assert.equal(await filters.locator('.workspace-schedule-toolbar').getByRole('group').count(), 1)
  await filters.getByLabel('Monthly schedule').waitFor()
  await capture('calendar')
  await filters.getByRole('button', { name: 'Agenda', exact: true }).click()
  await filters.getByRole('button', { name: 'North Landing litter pickup' }).waitFor()
  await capture('schedule')
  await filters.getByRole('button', { name: 'North Landing litter pickup' }).click()
  await filters.getByRole('button', { name: 'Roster', exact: true }).click()
  await filters.getByText('Trail lead · ready', { exact: true }).waitFor()
  assert.equal(await context.count(), 0, 'An open roster uses its shift context')
  await filters.setViewportSize({ width: 640, height: 780 })
  const shiftHeading = filters.locator('.workspace-occurrence .ov-record-identity')
  const shiftActions = filters.locator('.workspace-occurrence .ov-record-actions')
  assert.ok(await shiftHeading.evaluate(node => node.offsetWidth > 220), 'Shift identity has room before related actions')
  assert.ok((await shiftHeading.boundingBox()).y < (await shiftActions.boundingBox()).y, 'Compact roster actions sit below the shift')
  await capture('roster')
  await openFilterPage('Service hours')
  await filters.getByRole('heading', { name: 'Pending review' }).waitFor()
  assert.equal(await filters.locator('.workspace-hours-context').getByRole('group').count(), 1)
  await filters.getByRole('heading', { name: 'Avery Chen', exact: true }).waitFor()
  await capture('hours')
  const program = context.getByRole('combobox', { name: 'Program', exact: true })
  await program.click()
  await filters.getByRole('option', { name: 'Water Education', exact: true }).click()
  await context.getByText('Water Museum', { exact: true }).waitFor()
  assert.equal(await context.getByRole('combobox', { name: 'Service location' }).count(), 0, 'A fixed location is displayed as context')
  for (const name of ['Giving', 'Administration']) {
    await openFilterPage(name)
    assert.equal(await context.count(), 0, `${name} is not filtered by program and location`)
  }
  assert.equal(await filters.getByText('Workspace scope', { exact: true }).count(), 0)
  await organization.click()
  await filters.getByRole('option', { name: 'Harbor Neighbors', exact: true }).click()
  await openFilterPage('Today')
  await context.getByText('Harbor Hall', { exact: true }).waitFor()
  await filters.close()
  console.log('Page-specific workspace controls, keyboard switching and scoped data verified.')
} finally { await browser.close() }
