import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'

const url = process.env.OVELLE_DESKTOP_PREVIEW_URL || 'http://127.0.0.1:5175/'
const artifacts = process.env.OVELLE_ONBOARDING_CAPTURES
const expectPreview = process.env.OVELLE_EXPECT_ONBOARDING_PREVIEW === '1'
const browser = await chromium.launch()
try {
  // The real renderer runs against a controlled bridge. No accounts or data are written.
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, timezoneId: 'America/New_York' })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.addInitScript(() => {
    let created = false
    window.setupAttempts = []
    window.releaseCreate = null
    window.ovelleWorkflow = {
      status: async () => ({ signedIn: true }),
      signOut: async () => ({ revoked: true, localCleared: true }),
      request: async input => {
        if (input.operation === 'organizations') {
          return { organizations: created ? [{ id: 'test-org', name: 'Harbor Community Center' }] : [], nextCursor: null }
        }
        if (input.operation === 'programs') return { programs: [{ id: 'p', name: 'Community Pantry' }] }
        if (input.operation === 'locations') return { locations: [{ id: 'l', name: '123 Main Street' }] }
        if (input.operation === 'schedule') return { occurrences: [], nextCursor: null }
        if (input.operation === 'hours') return { submissions: [], nextCursor: null }
        if (input.operation === 'eventDrafts') return { events: [] }
        if (input.operation === 'volunteers') return { volunteers: [], nextCursor: null }
        if (input.operation === 'readiness') return { cases: [], nextCursor: null }
        if (input.operation !== 'createOrganization') throw Error('Unexpected operation ' + input.operation)
        window.setupAttempts.push(input)
        if (window.setupAttempts.length === 1) {
          await new Promise(resolve => { window.releaseCreate = resolve })
          throw new Error('Response lost')
        }
        created = true
        return { id: 'test-org', name: 'Harbor Community Center' }
      },
    }
  })
  let providerUnavailable = false
  const expectedAddress = '350 5th Avenue, New York, NY 10118, United States'
  await page.route('https://photon.komoot.io/api/**', async route => {
    const query = new URL(route.request().url()).searchParams.get('q')
    assert.ok(query === '350 5th' || query === '78 Manual Avenue' || query === expectedAddress, query)
    if (providerUnavailable) return route.fulfill({ status: 503 })
    const properties = { housenumber: '350', street: '5th Avenue', city: 'New York', state: 'NY', postcode: '10118', country: 'United States' }
    await route.fulfill({ json: { features: [{properties}, {properties}, {properties:{...properties, housenumber:'352'}}, {properties:{city:'New York'}}] } })
  })
  await page.goto(url)
  const heading = name => page.getByRole('heading', { name, exact: true })
  const field = name => page.getByLabel(name, { exact: true })
  const button = name => page.getByRole('button', { name, exact: true })
  const attempts = () => page.evaluate(() => window.setupAttempts)
  async function capture(name) {
    if (!artifacts) return
    await mkdir(artifacts, { recursive: true })
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: join(artifacts, name + '.png'), animations: 'disabled' })
  }

  await heading('Create your organization').waitFor()
  assert.equal(await button('Account menu').count(), 0, 'Profile must stay hidden throughout setup')
  await page.getByText('Choose an address from the list or enter it manually.', { exact: true }).waitFor()
  assert.equal(await page.getByRole('navigation', { name: 'Workspace' }).count(), 0)
  assert.equal(await field('Time zone').count(), 0)
  assert.deepEqual(await page.locator('.organization-setup__art svg[data-plane]').evaluateAll(ribbons =>
    ribbons.map(ribbon => ribbon.dataset.plane)), ['back', 'middle', 'front'])
  const setup = name => page.locator('.organization-setup__' + name)
  const midpoint = box => box.x + box.width / 2
  const tracker = await setup('tracker').boundingBox()
  const content = await setup('content').boundingBox()
  const progressBars = await setup('progress').locator('span').all()
  const firstBar = await progressBars[0].boundingBox()
  const lastBar = await progressBars.at(-1).boundingBox()
  assert.ok(Math.abs(midpoint(tracker) - midpoint(content)) < 1)
  assert.ok(Math.abs((firstBar.x + lastBar.x + lastBar.width) / 2 - midpoint(tracker)) < 1)
  assert.equal(await setup('step').evaluate(el => getComputedStyle(el).textAlign), 'center')
  assert.ok(tracker.y - content.y < 80)
  assert.ok((await setup('title').boundingBox()).y - tracker.y - tracker.height > 50)
  await capture('implemented-organization')
  await page.locator('.organization-setup[data-dev-update-pristine="true"]').waitFor()
  assert.equal(await page.locator('.workflow-app').getAttribute('data-dev-update-safe'), 'true', 'Blank setup can update')
  await field('Organization name').focus()
  assert.equal(await field('Organization name').evaluate(element => element === document.activeElement), true)
  await field('Organization name').fill('Unsaved')
  await heading('Create your organization').focus()
  assert.equal(await page.locator('.organization-setup').getAttribute('data-dev-update-pristine'), 'false', 'A draft defers updates')
  await field('Organization name').fill('')
  await heading('Create your organization').focus()
  assert.equal(await page.locator('.organization-setup').getAttribute('data-dev-update-pristine'), 'true')
  await button('Continue').click()
  await page.waitForFunction(() => document.activeElement?.id === 'setup-name')
  assert.equal(await page.locator('.organization-setup').getAttribute('data-dev-update-pristine'), 'false', 'Validation feedback defers updates')
  assert.equal(await field('Organization name').getAttribute('aria-invalid'), 'true')
  assert.notEqual(await field('Organization name').getAttribute('aria-describedby'), null)
  const art = page.locator('.organization-setup__art')
  for (const width of [320, 390, 721, 1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1080 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'Overflow at ' + width)
    const panel = await art.boundingBox()
    const pageWidth = await page.evaluate(() => document.documentElement.clientWidth)
    assert.ok(panel && panel.height > 0 && Math.abs(panel.x - pageWidth / 2) < 1,
      'The organization wave has a visible right-hand panel at ' + width)
  }
  await field('Organization name').fill('Harbor Community Center ')
  await field('Organization contact email').fill('team@example.org')
  const address = page.getByRole('combobox', { name: 'Home office address' })
  const continueBefore = await button('Continue').boundingBox()
  await address.fill('350 5th')
  const option = page.getByRole('option', { name: expectedAddress, exact: true })
  await option.waitFor()
  const streetLine = option.getByText('350 5th Avenue', { exact: true })
  const localityLine = option.getByText('New York, NY, 10118', { exact: true })
  const streetStyle = await streetLine.evaluate(el => [getComputedStyle(el).fontSize, getComputedStyle(el).color])
  const localityStyle = await localityLine.evaluate(el => [getComputedStyle(el).fontSize, getComputedStyle(el).color])
  assert.ok(parseFloat(localityStyle[0]) < parseFloat(streetStyle[0]))
  assert.notEqual(localityStyle[1], streetStyle[1])
  assert.ok((await localityLine.boundingBox()).y > (await streetLine.boundingBox()).y)
  const list = page.getByRole('listbox')
  assert.equal(await list.getByRole('option').count(), 2)
  const menu = setup('address-menu')
  const animationName = element => element.evaluate(el => getComputedStyle(el).animationName)
  assert.equal(await animationName(menu), 'organization-setup-options-in')
  await menu.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  const inputBox = await address.boundingBox()
  const menuBox = await list.boundingBox()
  assert.ok(menuBox.y - inputBox.y - inputBox.height >= 0 && menuBox.y - inputBox.y - inputBox.height <= 8)
  assert.ok(Math.abs(menuBox.x - inputBox.x) <= 17)
  assert.deepEqual(await button('Continue').boundingBox(), continueBefore)
  assert.equal(await page.getByText(/photon/i).count(), 0)
  await address.press('Escape')
  assert.equal(await list.count(), 0)
  await address.press('ArrowDown')
  await option.waitFor()
  await capture('implemented-address-suggestions')
  await address.press('ArrowDown')
  assert.equal(await option.getAttribute('aria-selected'), 'true')
  await address.press('Enter')
  assert.equal(await address.inputValue(), expectedAddress)
  assert.equal(await page.getByRole('listbox').count(), 0)
  assert.equal(await button('Continue').locator('path').getAttribute('stroke'), 'white')
  const action = await button('Continue').boundingBox()
  const form = await page.locator('.organization-setup form').boundingBox()
  assert.ok(Math.abs((form.x + form.width) - (action.x + action.width)) < 1)
  await button('Continue').click()
  await heading('Create an event').waitFor()
  assert.equal(await heading('Create an event').evaluate(el => el === document.activeElement), true)
  await page.keyboard.press('Tab')
  assert.equal(await field('Program title').evaluate(el => el === document.activeElement), true)
  assert.equal(await animationName(setup('stack')), 'organization-setup-step-in')
  const focusDuration = () => setup('field').first().evaluate(el => getComputedStyle(el, '::after').transitionDuration)
  assert.equal(await focusDuration(), '0.12s')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await animationName(setup('stack')), 'none')
  assert.equal(await focusDuration(), '0s')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await capture('implemented-experience')
  const long = 'Community'.repeat(12)
  await field('Program title').fill(long)
  await field('Event address').fill('78 Manual Avenue')
  await button('Review details').click()
  await heading('Finish setting up').waitFor()
  assert.deepEqual(await attempts(), [])
  await page.setViewportSize({ width: 320, height: 700 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  await page.setViewportSize({ width: 1920, height: 1080 })
  await button('Back').click()
  assert.equal(await field('Program title').inputValue(), long)
  await field('Program title').fill('Community Pantry')
  await button('Back').click()
  assert.equal(await field('Organization name').inputValue(), 'Harbor Community Center ')
  assert.equal(await address.inputValue(), expectedAddress)
  providerUnavailable = true
  await address.fill('78 Manual Avenue')
  await page.getByText('Enter the full address manually.', { exact: true }).waitFor()
  providerUnavailable = false
  await address.fill('350 5th')
  await option.click()
  assert.equal(await address.inputValue(), expectedAddress)
  await button('Continue').click()
  await button('Review details').click()
  assert.equal(await page.getByText('America/New_York', { exact: true }).count(), 0)
  await capture('implemented-review')
  await button('Create organization').click()
  await button('Creating organization…').waitFor()
  assert.equal(await button('Creating organization…').isDisabled(), true)
  assert.equal(await button('Account menu').count(), 0, 'Profile must stay hidden while setup is saving')
  assert.equal((await attempts()).length, 1)
  await page.evaluate(() => window.releaseCreate())
  const alert = page.getByRole('alert')
  await alert.waitFor()
  assert.equal(await alert.evaluate(el => el === document.activeElement), true)
  assert.equal(await button('Back').count(), 0)
  await capture('implemented-retry')
  await button('Retry setup').click()
  await heading('Today').waitFor()
  await button('Account menu').waitFor()
  const workspaceName = page.locator('.workspace-organization')
  assert.equal(await workspaceName.textContent(), 'Harbor Community Center')
  const sideRail = page.getByRole('navigation', { name: 'Workspace', exact: true })
  assert.equal(await sideRail.getByRole('button').count(), 6)
  const today = sideRail.getByRole('button', { name: 'Today', exact: true })
  assert.equal(await today.getAttribute('aria-current'), 'page')
  const schedule = sideRail.getByRole('button', { name: 'Schedule', exact: true })
  const scheduleTip = schedule.locator('..').locator('.workspace-rail-tooltip')
  assert.equal(await scheduleTip.isVisible(), false)
  await schedule.hover()
  await scheduleTip.waitFor()
  assert.equal(await scheduleTip.textContent(), 'Schedule')
  await schedule.focus()
  await schedule.press('Escape')
  await scheduleTip.waitFor({ state: 'hidden' })
  await page.mouse.move(100, 100)
  await today.focus()
  await page.keyboard.press('Tab')
  const volunteerButton = sideRail.getByRole('button', { name: 'Volunteers', exact: true })
  assert.equal(await volunteerButton.evaluate(element => document.activeElement === element), true)
  const volunteerTip = volunteerButton.locator('..').locator('.workspace-rail-tooltip')
  await volunteerTip.waitFor()
  assert.equal(await volunteerTip.textContent(), 'Volunteers')
  await page.keyboard.press('Escape')
  await volunteerTip.waitFor({ state: 'hidden' })
  for (const [width, height] of [[640, 480], [1920, 1080], [640, 480]]) {
    await page.setViewportSize({ width, height })
    for (const [name, empty] of [
      ['Volunteers', 'No volunteers yet'], ['Schedule', 'No shifts scheduled'],
      ['Service hours', 'No submitted hours'], ['Giving', 'No gifts yet'],
      ['Administration', 'Organization settings'], ['Today', 'Next shift'],
    ]) {
      const item = sideRail.getByRole('button', { name, exact: true })
      assert.equal(await item.textContent(), '')
      await item.click()
      await heading(name).waitFor()
      if (name === 'Schedule') await page.getByText(empty, { exact: true }).waitFor()
      else await heading(empty).waitFor()
      assert.equal(await item.getAttribute('aria-current'), 'page')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `${name} at ${width}×${height}`)
      assert.equal(await page.locator('.row-button,.table-row,.workspace-directory li').count(), 0)
      assert.equal(await page.getByText('Community Pantry', { exact: true }).first().isVisible().catch(() => false), false)
    }
    await page.mouse.move(width - 5, height - 5)
    await capture(`workspace-today-${width}`)
  }
  const subpages = {
    Volunteers: [['Readiness', 'No readiness cases'], ['Intake setup', 'No application forms'], ['Possible duplicates', 'No duplicates to review']],
    Schedule: [['Opportunities', 'No opportunities yet'], ['Group bookings', 'No group bookings'], ['Day-of roster', 'Choose an occurrence from Schedule'], ['Coverage', 'Choose an occurrence from Schedule']],
    'Service hours': [['Follow-up', 'No hours need follow-up'], ['Recognition', 'No recognition records']],
    Giving: [['Payment issues', 'No payment issues'], ['Giving page', 'No giving page'], ['Donor portal', 'No donor records']],
    Administration: [['My access', 'No access changes to review'], ['Data operations', 'No imports or exports']],
  }
  for (const [name, views] of Object.entries(subpages)) {
    await sideRail.getByRole('button', { name, exact: true }).click()
    for (const [tab, empty] of views) {
      const tabButton = page.getByRole('navigation', { name: `${name} views` }).getByRole('button', { name: tab, exact: true })
      await tabButton.click()
      await page.getByText(empty, { exact: !['Coverage', 'Day-of roster'].includes(tab) }).waitFor()
      assert.equal(await tabButton.getAttribute('aria-current'), 'page')
      assert.equal(await page.locator('.row-button,.table-row,.workspace-directory li').count(), 0)
    }
  }
  for (const [name, tab, record, empty] of [
    ['Volunteers', 'Intake setup', 'Form templates', 'No form templates'],
    ['Volunteers', 'Intake setup', 'Role requirements', 'No role requirements'],
    ['Administration', 'Data operations', 'Imports', 'No import batches'],
    ['Administration', 'Data operations', 'Reports', 'No reports'],
  ]) {
    await sideRail.getByRole('button', { name, exact: true }).click()
    const parent = page.getByRole('navigation', { name: `${name} views` }).getByRole('button', { name: tab, exact: true })
    await parent.click()
    await button(record).click()
    await heading(empty).waitFor()
    assert.equal(await parent.getAttribute('aria-current'), 'page')
    await button(`Back to ${tab}`).click()
    assert.equal(await button(record).isVisible(), true)
  }
  await schedule.click()
  await page.getByText('No shifts scheduled', { exact: true }).waitFor()
  const dateRange = page.locator('.workspace-week-toolbar [aria-live]')
  const previousRange = await dateRange.textContent()
  await button('Next week').click()
  assert.notEqual(await dateRange.textContent(), previousRange)
  await button('Previous week').click()
  assert.equal(await dateRange.textContent(), previousRange)
  await today.click()
  const calls = await attempts()
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], calls[1])
  assert.deepEqual({ ...calls[0], idempotencyKey: '<key>' }, {
    operation: 'createOrganization', name: 'Harbor Community Center', contactEmail: 'team@example.org', timeZone: 'America/New_York',
    firstProgram: 'Community Pantry', officeAddress: expectedAddress, firstEventAddress: '78 Manual Avenue', firstEventDescription: '', firstEventBanner: null, idempotencyKey: '<key>',
  })
  const preview = button('Preview onboarding')
  assert.equal(await preview.count(), expectPreview ? 1 : 0)
  if (expectPreview) {
    await page.locator('.workflow-app[data-dev-update-safe="true"]').waitFor()
    assert.equal(await page.locator('form, input, textarea, [contenteditable="true"], [role="dialog"]').count(), 0)
    await preview.click()
    await heading('Create your organization').waitFor()
    assert.equal(await page.locator('.organization-setup').getAttribute('data-dev-update-pristine'), 'true', 'Blank preview can update')
    assert.equal(await button('Account menu').count(), 0)
    await field('Organization name').fill('Unsaved Preview Organization')
    assert.equal(await page.locator('.organization-setup').getAttribute('data-dev-update-pristine'), 'false', 'Preview drafts defer updates')
    await button('Exit preview').click()
    await preview.waitFor()
    await preview.click()
    assert.equal(await field('Organization name').inputValue(), '')
    await field('Organization name').fill('Sample Organization')
    await field('Organization contact email').fill('example@example.org')
    await address.fill('78 Manual Avenue')
    await button('Continue').click()
    await field('Program title').fill('Sample Program')
    await field('Event address').fill('78 Manual Avenue')
    await button('Review details').click()
    await heading('Make it your space.').waitFor()
    await page.setViewportSize({ width: 1920, height: 1080 })
    const folio = page.getByRole('region', { name: 'Sample Organization' })
    await folio.getByText('Sample Program', { exact: true }).waitFor()
    const guestAction = await folio.getByRole('button', { name: 'Continue as a guest' }).boundingBox()
    const accountAction = await folio.getByRole('button', { name: 'Create account' }).boundingBox()
    assert.ok(guestAction.x + guestAction.width <= accountAction.x, 'Guest precedes account in the desktop dock')
    assert.equal(await button('Create organization').count(), 0)
    await page.getByText('Preview only. No organization will be created or changed.', { exact: true }).waitFor()
    await capture('preview-review-no-write')
    await button('Create account').click()
    await workspaceName.waitFor()
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Preview onboarding')
    assert.deepEqual(await attempts(), calls)
  }
  const fresh = await browser.newPage({ viewport: { width: 640, height: 480 } })
  fresh.on('pageerror', error => pageErrors.push(error.message))
  await fresh.route('https://photon.komoot.io/api/**', route => route.abort())
  await fresh.addInitScript(() => {
    let signedIn = false
    let attempts = 0
    window.earlyCalls = []
    window.ovelleWorkflow = {
      status: async () => ({ signedIn }),
      signIn: async () => {
        window.earlyCalls.push('signIn')
        signedIn = ++attempts === 2
        return { signedIn }
      },
      request: async input => {
        if (!signedIn) throw new Error('Attempted request before sign-in')
        window.earlyCalls.push(input.operation)
        if (input.operation === 'organizations') return { organizations: [], nextCursor: null }
        if (input.operation === 'createOrganization') return { id: 'new', name: input.name }
        if (input.operation === 'programs') return { programs: [] }
        throw new Error('Unexpected request')
      },
    }
  })
  const freshButton = name => fresh.getByRole('button', { name, exact: true })
  await fresh.goto(url)
  await fresh.getByRole('heading', { name: 'Create your organization' }).waitFor()
  await freshButton('Sign in to an existing account').waitFor()
  await fresh.getByLabel('Organization name').fill('Maple Street Pantry')
  await fresh.getByLabel('Organization contact email').fill('contact@example.org')
  await fresh.getByLabel('Home office address').fill('100 Main Street')
  await freshButton('Continue').click()
  await fresh.getByLabel('Program title').fill('Pantry')
  await fresh.getByLabel('Event address').fill('200 Event Street')
  await freshButton('Review details').click()
  assert.deepEqual(await fresh.evaluate(() => window.earlyCalls), [])
  await freshButton('Create account').click()
  await fresh.getByText('Browser approval wasn’t completed. You can try again.').waitFor()
  assert.deepEqual(await fresh.evaluate(() => window.earlyCalls), ['signIn'])
  await freshButton('Create account').click()
  await freshButton('Create organization').waitFor()
  await fresh.getByRole('heading', { name: 'Finish setting up' }).waitFor()
  assert.deepEqual(await fresh.evaluate(() => window.earlyCalls), ['signIn', 'signIn', 'organizations'])
  assert.equal(await freshButton('Account menu').count(), 0, 'Signing in must not expose Profile during setup')
  await freshButton('Create organization').click()
  await fresh.getByRole('heading', { name: 'Today', exact: true }).waitFor()
  assert.equal(await fresh.locator('.workspace-organization').textContent(), 'Maple Street Pantry')
  await freshButton('Account menu').waitFor()
  await fresh.close()
  assert.deepEqual(pageErrors, [])
  console.log('Verified setup validation, focus order, centered progress, reduced motion, reflow, retained values, explicit creation, safe retry, the six empty workspace pages and responsive icon navigation.')
} finally {
  await browser.close()
}
