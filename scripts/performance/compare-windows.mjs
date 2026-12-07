import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateSamples } from './validate-windows-samples.mjs'

export function summarize(values) {
  assert(values.length && values.every(Number.isFinite), 'nonempty finite sample set required')
  const sorted = [...values].sort((a, b) => a - b)
  return { n: sorted.length, p50: sorted[Math.ceil(sorted.length * .5) - 1],
    p95: sorted[Math.ceil(sorted.length * .95) - 1], p99: sorted[Math.ceil(sorted.length * .99) - 1] }
}

export function needsRegressionReview(before, after) {
  return before > 0 && after - before > 12 && (after - before) / before > .10
}

export function readRun(rows) {
  const environment = rows[0]
  assert.equal(environment?.kind, 'environment')
  assert.notEqual(environment.diagnostic, true, 'diagnostic runs are not benchmark evidence')
  assert.equal(rows.at(-1)?.kind, 'complete', 'incomplete run')
  validateSamples(rows, { blocks: environment.blocks, cyclesPerBlock: environment.loops, launches: environment.launches,
    requireWarmups: environment.warmupEvidence === 'explicit-v1' })
  const power = new Set([environment.power, rows.at(-1).power, ...rows.filter(row => row.kind === 'block' || row.kind === 'launch-block').map(row => row.power)])
  assert.equal(power.size, 1, 'power plan changed during run')
  const groups = new Map(), actions = new Map()
  const add = (key, value) => { if (!groups.has(key)) groups.set(key, []); groups.get(key).push(value) }
  for (const row of rows) {
    if (row.kind === 'sample') {
      // Preserve old raw files while consistently reporting these distinct workflows.
      const category = row.action === 'monthly-schedule' ? 'schedule'
        : row.action === 'pending-service-hours' ? 'service-hours' : row.category
      add(row.action === 'process-to-workspace' ? 'Workspace ready (ms)' : `${category} (ms)`, row.ms)
      if (!actions.has(row.action)) actions.set(row.action, [])
      actions.get(row.action).push(row.ms)
      if (row.action === 'process-to-workspace') add('First contentful paint (ms)', row.paint['first-contentful-paint'])
    } else if (row.kind === 'resource') {
      add('Workflow CPU (ms)', row.sampled.summary.cpuSeconds * 1000)
      add('Sampled workflow peak working set (MiB)', row.sampled.summary.sampledPeakWorkingSetKiB / 1024)
    } else if (row.kind === 'idle') {
      assert(row.sampled?.summary?.stableProcessSet && Number.isFinite(row.sampled.summary.cpuSeconds), 'invalid idle CPU')
      assert(Number.isFinite(row.sampled.summary.sampledPeakWorkingSetKiB) && row.sampled.summary.sampledPeakWorkingSetKiB > 0, 'invalid idle working set')
      add('Idle CPU (ms)', row.sampled.summary.cpuSeconds * 1000)
      add('Sampled idle peak working set (MiB)', row.sampled.summary.sampledPeakWorkingSetKiB / 1024)
    }
  }
  const summarizeMap = map => Object.fromEntries([...map].map(([key, values]) => [key, summarize(values)]))
  const idleBlocks = rows.filter(row => row.kind === 'idle').map(row => row.block)
  assert.deepEqual(idleBlocks.sort((a, b) => a - b), Array.from({ length: environment.blocks }, (_, index) => index), 'idle block coverage')
  return { environment, graphics: rows.find(row => row.kind === 'graphics'), graphicsReady: rows.find(row => row.kind === 'graphics-ready'), fixture: rows.find(row => row.kind === 'fixture'), metrics: summarizeMap(groups), actions: summarizeMap(actions) }
}

export function assertComparable(first, second) {
  // Runs created before samplingMode was recorded used the 100 ms sampler.
  assert.equal(second.environment.samplingMode ?? 'interval-100ms', first.environment.samplingMode ?? 'interval-100ms', 'sampling mode mismatch')
  for (const key of ['windows', 'cpu', 'arch', 'memoryBytes', 'power', 'fixtureCount', 'shiftCount', 'fixtureDate', 'packaged', 'node']) {
    assert(first.environment[key] !== undefined && first.environment[key] !== null, `missing baseline environment: ${key}`)
    assert(second.environment[key] !== undefined && second.environment[key] !== null, `missing comparison environment: ${key}`)
    assert.deepEqual(second.environment[key], first.environment[key], `environment mismatch: ${key}`)
  }
  assert(first.graphics && second.graphics, 'graphics record required')
  assert.deepEqual(second.graphics.displays, first.graphics.displays, 'display mismatch')
  assert.deepEqual(second.graphics.primaryDisplayId, first.graphics.primaryDisplayId, 'primary display mismatch')
  assert.equal(first.graphicsReady?.gpuFeatureStatus?.gpu_compositing, 'enabled', 'baseline GPU compositing required')
  assert.deepEqual(second.graphicsReady?.gpuFeatureStatus, first.graphicsReady.gpuFeatureStatus, 'ready GPU features mismatch')
  const devices = run => run.graphicsReady?.gpuInfo?.gpuDevice?.map(({ vendorId, deviceId, subSysId, driverVersion }) => ({ vendorId, deviceId, subSysId, driverVersion }))
  assert(devices(first)?.length && devices(second)?.length, 'GPU device inventory required')
  assert.deepEqual(devices(second), devices(first), 'GPU device or driver mismatch')
  assert(first.fixture?.fingerprint?.sha256 && second.fixture?.fingerprint?.sha256, 'fixture fingerprint required')
  assert.equal(second.fixture.fingerprint.sha256, first.fixture.fingerprint.sha256, 'fixture contents mismatch')
  assert.deepEqual(Object.keys(second.metrics), Object.keys(first.metrics), 'metric mix mismatch')
  assert.deepEqual(Object.keys(second.actions), Object.keys(first.actions), 'action mix mismatch')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2)
  assert(files.length, 'provide baseline and optional comparison JSONL files')
  const runs = await Promise.all(files.map(async file => readRun((await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line)))))
  for (const run of runs.slice(1)) assertComparable(runs[0], run)
  const gain = (before, after) => before > 0 ? ((before - after) * 100 / before).toFixed(1) + '%' : 'n/a'
  console.log('| Run | Metric | n | P50 | P95 | P99 | vs previous P50/P95/P99 | vs baseline P50/P95/P99 |')
  console.log('|---|---|---:|---:|---:|---:|---|---|')
  runs.forEach((run, index) => Object.entries(run.metrics).forEach(([name, value]) => {
    const delta = reference => reference ? ['p50', 'p95', 'p99'].map(key => gain(reference.metrics[name][key], value[key])).join(' / ') : '—'
    console.log(`| ${files[index]} | ${name} | ${value.n} | ${value.p50.toFixed(2)} | ${value.p95.toFixed(2)} | ${value.p99.toFixed(2)} | ${delta(runs[index - 1])} | ${delta(index ? runs[0] : null)} |`)
  }))
  for (const [index, run] of runs.entries()) {
    if (run.environment.launches < 100) console.log(`\n${files[index]}: startup P95/P99 are exploratory (${run.environment.launches} launches).`)
  }
  if (process.env.OVELLE_BENCH_RAW_SUMMARY === '1') {
    console.log('\n| Run | Action | n | P50 | P95 | P99 | vs previous P50/P95/P99 | vs baseline P50/P95/P99 | P95 review |')
    console.log('|---|---|---:|---:|---:|---:|---|---|---|')
    runs.forEach((run, index) => Object.entries(run.actions).forEach(([name, value]) => {
      const delta = reference => reference ? ['p50', 'p95', 'p99'].map(key => gain(reference.actions[name][key], value[key])).join(' / ') : '—'
      const references = [runs[index - 1], index ? runs[0] : null].filter(Boolean)
      const review = references.some(ref => needsRegressionReview(ref.actions[name].p95, value.p95)) ? 'investigate and repeat' : '—'
      console.log(`| ${files[index]} | ${name} | ${value.n} | ${value.p50.toFixed(2)} | ${value.p95.toFixed(2)} | ${value.p99.toFixed(2)} | ${delta(runs[index - 1])} | ${delta(index ? runs[0] : null)} | ${review} |`)
    }))
  }
}
