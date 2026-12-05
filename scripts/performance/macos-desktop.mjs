import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { arch, platform, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { _electron } from 'playwright'

const output = resolve(process.argv[2] ?? '')
const loops = Number(process.argv[3] ?? 25)
const blocks = Number(process.argv[4] ?? 4)
const launches = Number(process.argv[5] ?? 0)
assert.equal(platform(), 'darwin')
assert(output !== process.cwd() && [loops, blocks, launches].every(value => Number.isSafeInteger(value) && value >= 0))
await mkdir(output, { recursive: true })
assert.equal((await readdir(output)).length, 0, 'Use a new output directory for each run')
const dir = await mkdtemp(join(output, 'profiles-'))
const template = join(dir, 'fixture')
const metricsPath = join(output, 'measurements.jsonl')
const binary = process.env.OVELLE_PACKAGED_DESKTOP_BINARY
const fixtureCount = 140
const shiftCount = 36
const command = (exe, ...args) => execFileSync(exe, args, { encoding: 'utf8' }).trim()
const power = () => command('/usr/bin/pmset', '-g', 'batt').split('\n')[0]
const record = data => appendFile(metricsPath, JSON.stringify(data) + '\n')
async function fingerprintBuild() {
  const root = resolve('apps/desktop/out')
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort()
  const hash = createHash('sha256')
  let mainBytes = 0, rendererBytes = 0
  for (const file of files) {
    const bytes = await readFile(file)
    hash.update(file.slice(root.length)).update('\0').update(createHash('sha256').update(bytes).digest())
    if (file.startsWith(join(root, 'main') + '/')) mainBytes += bytes.length
    if (file.startsWith(join(root, 'renderer') + '/')) rendererBytes += bytes.length
  }
  return { sha256: hash.digest('hex'), mainBytes, rendererBytes }
}

await record({
  kind: 'environment', revision: command('git', 'rev-parse', 'HEAD'),
  time: new Date().toISOString(), model: command('/usr/sbin/sysctl', '-n', 'hw.model'),
  macOS: command('/usr/bin/sw_vers', '-productVersion'), arch: arch(),
  memoryBytes: totalmem(), power: power(), fixtureCount, shiftCount, loops, blocks, launches,
  packaged: Boolean(binary), node: process.version, build: binary ? null : await fingerprintBuild(),
})

async function open(profile) {
  const start = performance.now()
  const absoluteStart = performance.timeOrigin + start
  const app = await _electron.launch({
    executablePath: binary || createRequire(import.meta.url)('electron'),
    args: [...(binary ? [] : [resolve('apps/desktop/out/main/index.js')]), `--user-data-dir=${profile}`],
    // Keep the native renderer/window path, but point benchmark network traffic
    // at a closed local port so a hosted response cannot alter corpus or timings.
    env: { ...process.env, HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' },
  })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(10_000)
    await page.route(/^https?:/, route => route.abort())
    await app.evaluate(async ({ app, session }) => {
      await app.whenReady()
      const deny = current => current.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] },
        (_details, callback) => callback({ cancel: true }))
      deny(session.defaultSession)
      app.on('session-created', deny)
      globalThis.fetch = async () => { throw new Error('Benchmark runs offline') }
    })
    return { app, page, start, absoluteStart }
  } catch (error) {
    await app.close()
    throw error
  }
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
const heading = (page, name) => page.getByRole('heading', { name, exact: true })
const nav = (page, name) => button(page.getByRole('navigation', { name: 'Workspace', exact: true }), name)
const shown = async locator => {
  const interactive = locator.and(locator.page().locator(':not([inert], [inert] *)'))
  await interactive.waitFor()
  await interactive.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}
const paint = (page, start) => page.evaluate(start => Object.fromEntries(
  performance.getEntriesByType('paint').map(entry => [entry.name, performance.timeOrigin + entry.startTime - start]),
), start)

async function seed() {
  const { app, page } = await open(template)
  try {
    await heading(page, 'Create your organization').waitFor()
    await page.getByLabel('Organization name').fill('Benchmark Harbor')
    await page.getByLabel('Organization contact email').fill('bench@example.org')
    await page.getByLabel('Home office address').fill('1 Main Street, Tampa')
    await button(page, 'Continue').click()
    await page.getByLabel('Program title').fill('Community Pantry')
    await page.getByLabel('Event address').fill('2 Main Street, Tampa')
    await page.getByLabel('Description').fill('Synthetic benchmark workspace')
    await button(page, 'Review details').click()
    await button(page, 'Continue as a guest').click()
    await nav(page, 'Volunteers').waitFor()
    await page.evaluate(async ({ fixtureCount, shiftCount }) => {
      const { request } = window.ovelleWorkflow
      const { organizations: [org] } = await request({ operation: 'organizations' })
      const { programs: [program] } = await request({ operation: 'programs', organizationId: org.id })
      const { locations: [location] } = await request({ operation: 'locations', organizationId: org.id, programId: program.id })
      const scope = { organizationId: org.id, programId: program.id, locationId: location.id }
      const write = (operation, fields) => request({ ...scope, ...fields, operation, idempotencyKey: crypto.randomUUID() })
      for (let index = 0; index < fixtureCount; index++) {
        const created = await write('createVolunteer', { displayName: 'Benchmark Person ' + String(index).padStart(3, '0') })
        if (!created.id) throw new Error('Fixture volunteer creation failed')
      }
      const now = new Date()
      for (let index = 0; index < shiftCount; index++) {
        const start = new Date(now.getFullYear(), now.getMonth(), index < 24 ? index + 1 : now.getDate() - index + 23, index < 24 ? 9 : 14).getTime()
        const { id: occurrenceId } = await write('createOccurrence', {
          title: 'Benchmark Shift ' + String(index).padStart(3, '0'), startsAt: start, endsAt: start + 7200000, capacity: 8,
        })
        if (!occurrenceId) throw new Error('Fixture shift creation failed')
        const role = await write('createRole', { occurrenceId, name: 'Pantry volunteer', capacity: 8 })
        if (!role.id) throw new Error('Fixture role creation failed')
        await write('publishOccurrence', { occurrenceId })
      }
    }, { fixtureCount, shiftCount })
  } finally {
    await app.close()
  }
  assert((await stat(join(template, 'guest-workspace.sqlite'))).size > 0)
}

async function resources(app) {
  return app.evaluate(({ app }) => app.getAppMetrics().map(p => ({
    pid: p.pid, type: p.type, cpuSeconds: p.cpu.cumulativeCPUUsage ?? null,
    cpuPercent: p.cpu.percentCPUUsage, rssKiB: p.memory.workingSetSize ?? null,
  })))
}

async function repeat(block, count, startupOnly = false) {
  const profile = join(dir, 'test-' + block)
  await cp(template, profile, { recursive: true })
  const { app, page, start, absoluteStart } = await open(profile)
  try {
    await shown(nav(page, 'Volunteers'))
    const readyMs = performance.now() - start
    await record({ kind: 'sample', category: 'startup', action: 'process-to-workspace', block,
      ms: readyMs, paint: await paint(page, absoluteStart), resources: await resources(app) })
    if (startupOnly) return
    page.on('pageerror', error => console.error(error))
    const directory = page.getByRole('list', { name: 'Volunteer directory' })
    const volunteer = 'Benchmark Person 001'
    const find = page.getByLabel(/^Find a (loaded )?volunteer$/)
    const row = index => directory.getByRole('listitem').filter({ hasText: 'Benchmark Person ' + index })
    const reports = page.getByRole('navigation', { name: 'Service hours views' })
    const readyToday = heading(page, 'Today')
    const tidy = page.getByRole('dialog', { name: 'New volunteer', exact: true })
    // Click with stable coordinates and report until the expected interactive
    // result paints. Scroll/actionability checks happen before starting the clock.
    async function timed(category, action, from, to, index, fill) {
      await from.waitFor()
      await from.scrollIntoViewIfNeeded()
      const bounds = await from.boundingBox()
      assert(bounds, action)
      const before = performance.now()
      if (fill === undefined) await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      else await from.fill(fill)
      await shown(to)
      const ms = performance.now() - before
      if (index >= 0) await record({ kind: 'sample', category, action, block, index, ms })
    }
    for (let index = -2; index < count; index++) {
      const started = performance.now()
      const before = index >= 0 && await resources(app)
      try {
        await timed('navigation', 'volunteer-directory', nav(page, 'Volunteers'), row('001'), index)
        await timed('directory', 'filter-directory', find, directory.locator('li:only-child').filter({ hasText: 'Benchmark Person 017' }), index, 'Person 017')
        await shown(row('017'))
        assert.equal(await directory.getByRole('listitem').count(), 1)
        await find.clear()
        await timed('directory', 'open-volunteer', row('001').getByRole('button'), heading(page, volunteer), index)
        await nav(page, 'Today').click()
        await readyToday.waitFor()
        await nav(page, 'Volunteers').click()
        await timed('dialog', 'new-volunteer', button(page, 'New volunteer'), tidy, index)
        await tidy.getByLabel('Volunteer name').fill(volunteer)
        await timed('lookup', 'duplicate-search', button(tidy, 'Search existing volunteers'),
          tidy.getByText('Existing volunteer', { exact: true }), index)
        await button(tidy, 'Cancel').click()
        await timed('navigation', 'monthly-schedule', nav(page, 'Schedule'),
          page.getByRole('region', { name: 'Monthly schedule' }).getByRole('button', { name: /^Benchmark Shift 001,/ }), index)
        await timed('navigation', 'pending-service-hours', nav(page, 'Service hours'), heading(page, 'No hours to review'), index)
        await timed('navigation', 'report-page', button(reports, 'Reports'), button(page, 'Run report'), index)
        await timed('report', 'run-participation-report', button(page, 'Last 30 days'), heading(page, 'Participation summary'), index)
        assert.match(await page.getByLabel('Date range totals').innerText(), /Published shifts\s+[1-9]/)
        await timed('navigation', 'today', nav(page, 'Today'), readyToday, index)
      } catch (error) {
        await page.screenshot({ path: join(output, 'failed.png') }).catch(() => {})
        throw error
      }
      if (index >= 0) await record({ kind: 'resource', block, index, before,
        after: await resources(app), intervalMs: performance.now() - started })
    }
    // Sample idle separately so blocking or expensive work isn't simply
    // displaced beyond a single input's measured completion boundary.
    const before = await resources(app)
    const idleStart = performance.now()
    await pause(1000)
    await record({ kind: 'idle', block, before, after: await resources(app), intervalMs: performance.now() - idleStart })
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true })
  }
}

try {
  await seed()
  for (let block = 0; block < blocks; block++) {
    console.log(`Block ${block + 1}/${blocks} (${power()})`)
    await record({ kind: 'block', block, power: power() })
    await repeat(block, loops)
  }
  for (let block = blocks; block < launches; block++) {
    if (block % 10 === 0) {
      console.log(`Process starts ${block}/${launches} (${power()})`)
      await record({ kind: 'block', block, power: power() })
    }
    await repeat(block, 0, true)
  }
  await record({ kind: 'complete', power: power() })
} finally {
  await rm(dir, { recursive: true, force: true })
}
