import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summarizeResources } from './resource-summary.mjs'

test('uses maximum concurrent working set and rejects CPU totals when processes churn', () => {
  const snapshots = [
    { atMs: 0, processes: [{ pid: 1, workingSetKiB: 10, cpuSeconds: 1 }, { pid: 2, workingSetKiB: 30, cpuSeconds: 2 }] },
    { atMs: 50, processes: [{ pid: 1, workingSetKiB: 40, cpuSeconds: 2 }, { pid: 2, workingSetKiB: 20, cpuSeconds: 4 }] },
    { atMs: 100, processes: [{ pid: 1, workingSetKiB: 20, cpuSeconds: 3 }, { pid: 2, workingSetKiB: 10, cpuSeconds: 5 }] },
  ]
  assert.deepEqual(summarizeResources(snapshots), { sampleCount: 3, intervalMs: 100, sampledPeakWorkingSetKiB: 60, cpuSeconds: 5, stableProcessSet: true })
  snapshots[1].processes[1].pid = 3
  const churn = summarizeResources(snapshots)
  assert.equal(churn.cpuSeconds, null)
  assert.equal(churn.stableProcessSet, false)
  assert.throws(() => summarizeResources([snapshots[0]]))
})
