import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateSamples, workflowActions } from './validate-windows-samples.mjs'

test('requires every expected action and every unique cycle', () => {
  const rows = Array.from({ length: 4 }, (_, block) => ({ kind: 'launch-block', block, firstIndex: block }))
  rows.push(...[0, 1, 2, 3].map(block => ({ kind: 'sample', action: 'process-to-workspace', block, ms: 20, paint: { 'first-contentful-paint': 10 } })))
  for (const action of workflowActions) for (let block = 0; block < 2; block++) for (let index = 0; index < 2; index++) {
    rows.push({ kind: 'sample', action, block, index, ms: 1 })
  }
  for (let block = 0; block < 2; block++) for (let index = 0; index < 2; index++) {
    rows.push({ kind: 'resource', block, index, sampled: { summary: { stableProcessSet: true, cpuSeconds: 1, sampledPeakWorkingSetKiB: 100, sampleCount: 2 } } })
  }
  const options = { blocks: 2, cyclesPerBlock: 2, launches: 4 }
  assert.deepEqual(validateSamples(rows, options), { launches: 4, cycles: 4, actions: 10 })
  assert.throws(() => validateSamples(rows, { ...options, requireWarmups: true }))
  const withWarmups = [...[0, 1].flatMap(block => [-2, -1].map(index => ({ kind: 'warmup', block, index }))), ...rows]
  assert.deepEqual(validateSamples(withWarmups, { ...options, requireWarmups: true }), { launches: 4, cycles: 4, actions: 10 })
  assert.throws(() => validateSamples(withWarmups.filter(row => !(row.kind === 'warmup' && row.block === 1 && row.index === -1)), { ...options, requireWarmups: true }))
  assert.throws(() => validateSamples([...rows, ...withWarmups.filter(row => row.kind === 'warmup')], { ...options, requireWarmups: true }))
  assert.throws(() => validateSamples(rows.filter(row => row.action !== 'today'), options))
  const duplicate = structuredClone(rows)
  duplicate.find(row => row.action === 'today' && row.block === 0 && row.index === 1).index = 0
  assert.throws(() => validateSamples(duplicate, options))
  const missingPaint = structuredClone(rows)
  delete missingPaint.find(row => row.action === 'process-to-workspace').paint['first-contentful-paint']
  assert.throws(() => validateSamples(missingPaint, options))
  const churn = structuredClone(rows)
  churn.find(row => row.kind === 'resource').sampled.summary.stableProcessSet = false
  assert.throws(() => validateSamples(churn, options))
})
