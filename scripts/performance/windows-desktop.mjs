import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { arch, cpus, platform, release, totalmem } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { _electron } from 'playwright'
import { fingerprintBuild } from './build-fingerprint.mjs'
import { validateSamples } from './validate-windows-samples.mjs'
import { summarizeResources } from './resource-summary.mjs'
import { assertRunDate } from './fixture-date.mjs'
import { launchPlan } from './launch-plan.mjs'

const output = resolve(process.argv[2] ?? '')
const loops = Number(process.argv[3] ?? 25)
const blocks = Number(process.argv[4] ?? 4)
const launches = Number(process.argv[5] ?? 0)
assert.equal(platform(), 'win32')
// Do not collect benchmark data until Windows process accounting and fixture
// determinism have been validated against independent native observations.
assert(['diagnostic', 'prebaseline'].includes(process.env.OVELLE_BENCH_MODE), 'Choose diagnostic or prebaseline; validated benchmark mode is not yet enabled')
const samplingMode = process.env.OVELLE_BENCH_SAMPLING || 'interval-100ms'
assert(['interval-100ms', 'endpoints-only'].includes(samplingMode), 'unknown sampling mode')
assert(samplingMode !== 'endpoints-only' || process.env.OVELLE_BENCH_MODE === 'diagnostic', 'endpoint-only sampling is diagnostic only')
assert(output !== process.cwd() && [loops, blocks, launches].every(value => Number.isSafeInteger(value) && value >= 0))
const configuredAuditRoot = process.env.OVELLE_AUDIT_ROOT
assert(configuredAuditRoot && isAbsolute(configuredAuditRoot), 'Set OVELLE_AUDIT_ROOT to an absolute, existing audit folder')
const auditRoot = await realpath(configuredAuditRoot)
function isInside(parent, child) {
  const path = relative(parent, child)
  return path !== '' && path !== '..' && !path.startsWith('..\\') && !isAbsolute(path)
}
const workspaceRoot = await realpath(process.cwd())
assert(auditRoot !== workspaceRoot && !isInside(workspaceRoot, auditRoot), 'audit folder must be outside the workspace')
assert(isInside(auditRoot, output), 'output must be a new directory inside the audit folder')
const outputParent = await realpath(dirname(output))
assert(outputParent === auditRoot || isInside(auditRoot, outputParent), 'resolved output parent escaped the audit folder')
await mkdir(output, { recursive: true })
assert(isInside(auditRoot, await realpath(output)), 'resolved output escaped the audit folder')
assert.equal((await readdir(output)).length, 0, 'Use a new output directory for each run')
const dir = await mkdtemp(join(output, 'profiles-'))
assert(isInside(await realpath(output), await realpath(dir)), 'resolved profiles escaped the output directory')
// Retain the seed outside temporary working profiles so later stages can copy it.
const template = join(output, 'fixture')
const sourceFixture = process.env.OVELLE_BENCH_FIXTURE
const metricsPath = join(output, 'measurements.jsonl')
const binary = process.env.OVELLE_PACKAGED_DESKTOP_BINARY
const fixtureCount = 140
const shiftCount = 36
const fixtureDate = process.env.OVELLE_BENCH_FIXTURE_DATE
assertRunDate(fixtureDate)
const command = (exe, ...args) => execFileSync(exe, args, { encoding: 'utf8' }).trim()
const power = () => command('powercfg.exe', '/getactivescheme')
const record = data => appendFile(metricsPath, JSON.stringify(data) + '\n')
// Observe background activity between blocks, without stopping user processes.
// The short sample cannot establish the load during the following timed block.
const conditionsScript = `
$start = @{}
Get-Process | ForEach-Object { if ($null -ne $_.CPU) { $start[$_.Id] = $_.CPU } }
$from = [DateTime]::UtcNow
Start-Sleep -Seconds 1
$top = @(Get-Process | Where-Object { $null -ne $_.CPU -and $start.ContainsKey($_.Id) } |
  ForEach-Object { [pscustomobject]@{ name = $_.ProcessName; pid = $_.Id; cpuSeconds = [Math]::Round($_.CPU - $start[$_.Id], 6) } } |
  Sort-Object cpuSeconds -Descending | Select-Object -First 15)
$os = Get-CimInstance Win32_OperatingSystem
[pscustomobject]@{ from = $from.ToString('o'); to = [DateTime]::UtcNow.ToString('o');
  freePhysicalMemoryKiB = [long]$os.FreePhysicalMemory; sampledProcessCount = $start.Count; topProcesses = $top } |
  ConvertTo-Json -Depth 4 -Compress
`
const conditions = () => JSON.parse(command('powershell.exe', '-NoProfile', '-Command', conditionsScript))
let graphicsRecorded = false
let graphicsReadyRecorded = false

await record({
  kind: 'environment', diagnostic: true, mode: process.env.OVELLE_BENCH_MODE, revision: command('git', 'rev-parse', 'HEAD'),
  time: new Date().toISOString(), cpu: cpus()[0]?.model, windows: release(), arch: arch(),
  memoryBytes: totalmem(), power: power(), fixtureCount, shiftCount, fixtureDate, loops, blocks, launches,
  packaged: Boolean(binary), node: process.version, samplingMode, warmupEvidence: 'explicit-v1', build: binary ? null : await fingerprintBuild(resolve('apps/desktop/out')),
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
    if (!graphicsRecorded) {
      const graphics = await app.evaluate(async ({ app, screen }) => ({
        gpuFeatureStatus: app.getGPUFeatureStatus(),
        gpuInfo: await app.getGPUInfo('basic'),
        displays: screen.getAllDisplays().map(({ id, bounds, scaleFactor, rotation }) => ({ id, bounds, scaleFactor, rotation })),
        primaryDisplayId: screen.getPrimaryDisplay().id,
      }))
      await record({ kind: 'graphics', ...graphics })
      graphicsRecorded = true
    }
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
    await page.evaluate(async ({ fixtureCount, shiftCount, fixtureDate }) => {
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
      const [year, month, day] = fixtureDate.split('-').map(Number)
      const now = new Date(year, month - 1, day, 12)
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
    }, { fixtureCount, shiftCount, fixtureDate })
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

// Keep the raw snapshots for independent validation. Sampling adds automation
// overhead and cannot prove a continuous peak; compare only matched configurations.
async function startResourceSampling(app) {
  const snapshots = []
  let stopped = false
  let failure
  async function sample() {
    const processes = await resources(app)
    snapshots.push({ atMs: performance.now(), processes: processes.map(p => ({
      pid: p.pid, workingSetKiB: p.rssKiB, cpuSeconds: p.cpuSeconds,
    })) })
  }
  await sample()
  const running = (async () => {
    try {
      while (!stopped && samplingMode === 'interval-100ms') {
        await pause(100)
        if (!stopped) await sample()
      }
    } catch (error) { failure = error }
  })()
  return async () => {
    stopped = true
    await running
    if (failure) throw failure
    await sample()
    return { snapshots, summary: summarizeResources(snapshots) }
  }
}

async function repeat(block, count, startupOnly = false) {
  const profile = join(dir, 'test-' + block)
  await cp(template, profile, { recursive: true })
  const { app, page, start, absoluteStart } = await open(profile)
  try {
    await shown(nav(page, 'Volunteers'))
    const readyMs = performance.now() - start
    if (startupOnly) await record({ kind: 'sample', category: 'startup', action: 'process-to-workspace', block,
      ms: readyMs, paint: await paint(page, absoluteStart), resources: await resources(app) })
    if (!graphicsReadyRecorded) {
      const readyGraphics = await app.evaluate(async ({ app }) => ({
        gpuFeatureStatus: app.getGPUFeatureStatus(), gpuInfo: await app.getGPUInfo('basic'),
        completeGpuInfo: await app.getGPUInfo('complete'),
      }))
      await record({ kind: 'graphics-ready', ...readyGraphics })
      assert.equal(readyGraphics.gpuFeatureStatus.gpu_compositing, 'enabled', 'hardware GPU compositing required')
      graphicsReadyRecorded = true
    }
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
      const stopSampling = index >= 0 && await startResourceSampling(app)
      let sampled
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
        await timed('schedule', 'monthly-schedule', nav(page, 'Schedule'),
          page.getByRole('region', { name: 'Monthly schedule' }).getByRole('button', { name: /^Benchmark Shift 001,/ }), index)
        await timed('service-hours', 'pending-service-hours', nav(page, 'Service hours'), heading(page, 'No hours to review'), index)
        await timed('navigation', 'report-page', button(reports, 'Reports'), button(page, 'Run report'), index)
        await timed('report', 'run-participation-report', button(page, 'Last 30 days'), heading(page, 'Participation summary'), index)
        assert.match(await page.getByLabel('Date range totals').innerText(), /Published shifts\s+[1-9]/)
        await timed('navigation', 'today', nav(page, 'Today'), readyToday, index)
      } catch (error) {
        await page.screenshot({ path: join(output, 'failed.png') }).catch(() => {})
        throw error
      } finally {
        if (stopSampling) sampled = await stopSampling()
      }
      if (index >= 0) await record({ kind: 'resource', block, index, before,
        after: await resources(app), intervalMs: performance.now() - started, sampled })
      else await record({ kind: 'warmup', block, index })
    }
    // Sample idle separately so blocking or expensive work isn't simply
    // displaced beyond a single input's measured completion boundary.
    const before = await resources(app)
    const idleStart = performance.now()
    const stopIdleSampling = await startResourceSampling(app)
    let sampledIdle
    try { await pause(1000) } finally { sampledIdle = await stopIdleSampling() }
    await record({ kind: 'idle', block, before, after: await resources(app), intervalMs: performance.now() - idleStart, sampled: sampledIdle })
  } finally {
    await app.close()
    assert(isInside(await realpath(dir), await realpath(profile)), 'resolved profile escaped the profiles directory')
    await rm(profile, { recursive: true, force: true })
  }
}

try {
  if (sourceFixture) await cp(resolve(sourceFixture), template, { recursive: true, errorOnExist: true, force: false })
  else await seed()
  assert((await stat(join(template, 'guest-workspace.sqlite'))).size > 0, 'fixture database missing')
  await record({ kind: 'fixture', source: sourceFixture ? resolve(sourceFixture) : 'new',
    date: fixtureDate, fingerprint: await fingerprintBuild(template) })
  if (!graphicsRecorded) {
    const preflight = join(dir, 'graphics-preflight')
    await cp(template, preflight, { recursive: true })
    const { app } = await open(preflight)
    await app.close()
  }
  for (let block = 0; block < blocks; block++) {
    assertRunDate(fixtureDate)
    console.log(`Block ${block + 1}/${blocks} (${power()})`)
    await record({ kind: 'conditions', phase: 'workflow', block, ...conditions() })
    await record({ kind: 'block', block, power: power() })
    await repeat(block, loops)
  }
  for (const { index, block } of launchPlan(launches)) {
    assertRunDate(fixtureDate)
    if (index % (launches / 4) === 0) {
      console.log(`Startup block ${block + 1}/4 (${power()})`)
      await record({ kind: 'conditions', phase: 'startup', block, ...conditions() })
      await record({ kind: 'launch-block', block, firstIndex: index, power: power() })
    }
    await repeat(index, 0, true)
  }
  assertRunDate(fixtureDate)
  const rows = (await readFile(metricsPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const counts = validateSamples(rows, { blocks, cyclesPerBlock: loops, launches, requireWarmups: true })
  await record({ kind: 'complete', power: power(), counts })
} finally {
  assert(isInside(await realpath(output), await realpath(dir)), 'resolved profiles escaped the output directory')
  await rm(dir, { recursive: true, force: true })
}
