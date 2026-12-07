import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summarize, assertComparable, readRun, needsRegressionReview } from './compare-windows.mjs'
import { workflowActions } from './validate-windows-samples.mjs'

test('nearest-rank percentiles and environment comparisons', () => {
  assert.deepEqual(summarize([4, 1, 3, 2]), { n: 4, p50: 2, p95: 4, p99: 4 })
  assert.throws(() => summarize([]))
  assert.equal(needsRegressionReview(100, 112), false)
  assert.equal(needsRegressionReview(130, 143), false)
  assert.equal(needsRegressionReview(100, 113), true)
  const first = { environment: { windows: 'x', cpu: 'cpu', arch: 'x64', memoryBytes: 1, power: 'plan', fixtureCount: 140, shiftCount: 36, fixtureDate: '2026-12-06', packaged: false, node: 'v22' }, graphics: { displays: [{ scale: 1 }], primaryDisplayId: 1 }, graphicsReady: { gpuFeatureStatus: { gpu_compositing: 'enabled' }, gpuInfo: { gpuDevice: [{ vendorId: 1, deviceId: 2, subSysId: 3, driverVersion: 'x' }] } }, fixture: { fingerprint: { sha256: 'abc' } }, metrics: { startup: {} }, actions: { startup: {} } }
  assert.doesNotThrow(() => assertComparable(first, structuredClone(first)))
  const changed = structuredClone(first)
  changed.graphics.displays[0].scale = 1.5
  assert.throws(() => assertComparable(first, changed))
  const changedFixture = structuredClone(first)
  changedFixture.fixture.fingerprint.sha256 = 'def'
  assert.throws(() => assertComparable(first, changedFixture))
  const changedSampling = structuredClone(first)
  changedSampling.environment.samplingMode = 'endpoints-only'
  assert.throws(() => assertComparable(first, changedSampling))
  const changedDriver = structuredClone(first)
  changedDriver.graphicsReady.gpuInfo.gpuDevice[0].driverVersion = 'other'
  assert.throws(() => assertComparable(first, changedDriver))
  const missing = structuredClone(first)
  delete missing.environment.cpu
  assert.throws(() => assertComparable(first, missing))
})

test('reads complete runs and rejects missing action or idle samples', () => {
  const rows = [
    { kind: 'environment', blocks: 1, loops: 1, launches: 4, power: 'plan' },
    { kind: 'graphics', displays: [{ scaleFactor: 1 }] },
    { kind: 'block', block: 0, power: 'plan' },
    ...Array.from({ length: 4 }, (_, block) => ({ kind: 'launch-block', block, firstIndex: block, power: 'plan' })),
    ...Array.from({ length: 4 }, (_, block) => ({ kind: 'sample', action: 'process-to-workspace', category: 'startup', block, ms: 100, paint: { 'first-contentful-paint': 50 } })),
    ...workflowActions.map(action => ({ kind: 'sample', action, category: 'workflow', block: 0, index: 0, ms: 10 })),
    { kind: 'resource', block: 0, index: 0, sampled: { summary: { stableProcessSet: true, cpuSeconds: .1, sampledPeakWorkingSetKiB: 2048, sampleCount: 2 } } },
    { kind: 'idle', block: 0, sampled: { summary: { stableProcessSet: true, cpuSeconds: .01, sampledPeakWorkingSetKiB: 1024, sampleCount: 2 } } },
    { kind: 'complete', power: 'plan' },
  ]
  const run = readRun(rows)
  assert.equal(run.metrics['First contentful paint (ms)'].p95, 50)
  assert.equal(run.metrics['Workflow CPU (ms)'].p50, 100)
  assert.equal(run.metrics['Sampled idle peak working set (MiB)'].p50, 1)
  assert.equal(run.actions.today.n, 1)
  assert.equal(run.metrics['schedule (ms)'].n, 1)
  assert.equal(run.metrics['service-hours (ms)'].n, 1)
  assert.throws(() => readRun(rows.filter(row => row.action !== 'today')))
  assert.throws(() => readRun(rows.filter(row => row.kind !== 'idle')))
})
