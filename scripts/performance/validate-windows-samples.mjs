import assert from 'node:assert/strict'

export const workflowActions = Object.freeze([
  'volunteer-directory', 'filter-directory', 'open-volunteer', 'new-volunteer',
  'duplicate-search', 'monthly-schedule', 'pending-service-hours', 'report-page',
  'run-participation-report', 'today',
])

// Validate the exact block/cycle grid, including missing and duplicate samples.
// This is a sample-count gate, not a claim that timings or resources are valid.
export function validateSamples(rows, { blocks, cyclesPerBlock, launches, requireWarmups = false }) {
  assert(Number.isSafeInteger(blocks) && blocks > 0)
  assert(Number.isSafeInteger(cyclesPerBlock) && cyclesPerBlock > 0)
  assert(Number.isSafeInteger(launches) && launches >= blocks)
  assert.equal(launches % 4, 0, 'startup samples must divide into four blocks')
  if (requireWarmups) {
    const warmups = rows.filter(row => row.kind === 'warmup')
    assert.equal(warmups.length, blocks * 2, 'warmup count')
    for (let block = 0; block < blocks; block++) for (const index of [-2, -1]) {
      assert.equal(warmups.filter(row => row.block === block && row.index === index).length, 1, `warmup ${block}:${index}`)
    }
    for (let block = 0; block < blocks; block++) {
      const first = rows.findIndex(row => row.kind === 'warmup' && row.block === block && row.index === -2)
      const second = rows.findIndex(row => row.kind === 'warmup' && row.block === block && row.index === -1)
      const measured = rows.findIndex(row => row.kind === 'sample' && row.action !== 'process-to-workspace' && row.block === block)
      assert(first < second && second < measured, `warmups must precede block ${block} samples`)
    }
  }
  const launchBlocks = rows.filter(row => row.kind === 'launch-block')
  assert.deepEqual(launchBlocks.map(row => [row.block, row.firstIndex]),
    Array.from({ length: 4 }, (_, block) => [block, block * launches / 4]), 'startup block boundaries')
  const samples = rows.filter(row => row.kind === 'sample')
  const startup = samples.filter(row => row.action === 'process-to-workspace')
  assert.equal(startup.length, launches, 'startup sample count')
  assert.equal(new Set(startup.map(row => row.block)).size, launches, 'duplicate startup block')
  for (let block = 0; block < launches; block++) {
    assert(startup.some(row => row.block === block && Number.isFinite(row.ms) && row.ms >= 0 &&
      Number.isFinite(row.paint?.['first-contentful-paint']) && row.paint['first-contentful-paint'] >= 0), `invalid startup ${block}`)
  }
  for (const action of workflowActions) {
    const matching = samples.filter(row => row.action === action)
    assert.equal(matching.length, blocks * cyclesPerBlock, `${action} sample count`)
    const seen = new Set()
    for (const row of matching) {
      assert(Number.isInteger(row.block) && row.block >= 0 && row.block < blocks)
      assert(Number.isInteger(row.index) && row.index >= 0 && row.index < cyclesPerBlock)
      assert(Number.isFinite(row.ms) && row.ms >= 0)
      const key = `${row.block}:${row.index}`
      assert(!seen.has(key), `duplicate ${action} ${key}`)
      seen.add(key)
    }
  }
  const expected = new Set(['process-to-workspace', ...workflowActions])
  assert(samples.every(row => expected.has(row.action)), 'unexpected action')
  const resources = rows.filter(row => row.kind === 'resource')
  assert.equal(resources.length, blocks * cyclesPerBlock, 'resource sample count')
  const resourceKeys = new Set()
  for (const row of resources) {
    assert(Number.isInteger(row.block) && row.block >= 0 && row.block < blocks)
    assert(Number.isInteger(row.index) && row.index >= 0 && row.index < cyclesPerBlock)
    const key = `${row.block}:${row.index}`
    assert(!resourceKeys.has(key), `duplicate resource ${key}`)
    resourceKeys.add(key)
    const summary = row.sampled?.summary
    assert(summary?.stableProcessSet === true && Number.isFinite(summary.cpuSeconds) && summary.cpuSeconds >= 0, `invalid CPU ${key}`)
    assert(Number.isFinite(summary.sampledPeakWorkingSetKiB) && summary.sampledPeakWorkingSetKiB > 0 && summary.sampleCount >= 2, `invalid working set ${key}`)
  }
  return { launches, cycles: blocks * cyclesPerBlock, actions: workflowActions.length }
}
