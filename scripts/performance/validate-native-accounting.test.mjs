import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateNativeAccounting } from './validate-native-accounting.mjs'

function record(kind, block, index) {
  return { kind, block, index, before: [{ pid: 12, startTicks: '345', cpuSeconds: 1, workingSetBytes: 100 }],
    after: [{ pid: 12, startTicks: '345', cpuSeconds: 1.5, workingSetBytes: 110 }],
    changes: [{ pid: 12, startTicks: '345', cpuSeconds: .5 }], cpuSeconds: .5 }
}
test('requires a valid process identity and native CPU record for each workflow and idle block', () => {
  const rows = [record('native-resource', 0, 0), record('native-resource', 0, 1), record('native-idle', 0)]
  const options = { blocks: 1, cyclesPerBlock: 2 }
  assert.deepEqual(validateNativeAccounting(rows, options), { workflows: 2, idle: 1 })
  for (const mutate of [
    x => x.pop(),
    x => { x[1].index = 0 },
    x => { x[0].after[0].startTicks = '346' },
    x => { x[0].after[0].cpuSeconds = .5 },
    x => { x[0].changes[0].cpuSeconds = .6 },
    x => { x[0].cpuSeconds = 0 },
    x => { x[2].after[0].pid = 13 },
  ]) {
    const invalid = structuredClone(rows)
    mutate(invalid)
    assert.throws(() => validateNativeAccounting(invalid, options))
  }
})
