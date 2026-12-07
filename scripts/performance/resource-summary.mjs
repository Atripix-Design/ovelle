import assert from 'node:assert/strict'

// A peak across snapshots is a sampled peak, not a continuous OS high-water mark.
// CPU is comparable only when the same PIDs and nondecreasing counters are present.
// PID reuse cannot be ruled out without native creation-time metadata.
export function summarizeResources(snapshots) {
  assert(snapshots.length >= 2, 'at least two snapshots required')
  let peakWorkingSetKiB = 0
  const initial = new Map()
  let stable = true
  for (const [index, snapshot] of snapshots.entries()) {
    assert(Number.isFinite(snapshot.atMs))
    if (index) assert(snapshot.atMs > snapshots[index - 1].atMs, 'timestamps must increase')
    assert(snapshot.processes.length > 0, 'empty process snapshot')
    const current = new Map()
    for (const process of snapshot.processes) {
      assert(Number.isInteger(process.pid) && !current.has(process.pid), 'invalid or duplicate pid')
      assert(Number.isFinite(process.workingSetKiB) && process.workingSetKiB >= 0)
      current.set(process.pid, process)
    }
    peakWorkingSetKiB = Math.max(peakWorkingSetKiB, snapshot.processes.reduce((sum, p) => sum + p.workingSetKiB, 0))
    if (!index) for (const [pid, process] of current) initial.set(pid, process)
    else {
      const previous = new Map(snapshots[index - 1].processes.map(process => [process.pid, process]))
      if (current.size !== initial.size || [...initial.keys()].some(pid => !current.has(pid))) stable = false
      for (const [pid, process] of current) {
        if (!previous.has(pid) || !Number.isFinite(process.cpuSeconds) ||
            !Number.isFinite(previous.get(pid).cpuSeconds) || process.cpuSeconds < previous.get(pid).cpuSeconds) stable = false
      }
    }
  }
  const last = new Map(snapshots.at(-1).processes.map(process => [process.pid, process]))
  let cpuSeconds = null
  if (stable && [...initial].every(([pid, first]) => Number.isFinite(first.cpuSeconds) &&
    Number.isFinite(last.get(pid).cpuSeconds) && last.get(pid).cpuSeconds >= first.cpuSeconds)) {
    cpuSeconds = [...initial].reduce((sum, [pid, first]) => sum + last.get(pid).cpuSeconds - first.cpuSeconds, 0)
  }
  return { sampleCount: snapshots.length, intervalMs: snapshots.at(-1).atMs - snapshots[0].atMs,
    sampledPeakWorkingSetKiB: peakWorkingSetKiB, cpuSeconds, stableProcessSet: stable }
}
