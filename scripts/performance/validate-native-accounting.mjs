import assert from 'node:assert/strict'

// Endpoint accounting detects PID reuse and observed churn. It cannot detect a
// process that both starts and exits between observations, or a true memory peak.
export function validateNativeAccounting(rows, { blocks, cyclesPerBlock }) {
  assert(Number.isSafeInteger(blocks) && blocks > 0)
  assert(Number.isSafeInteger(cyclesPerBlock) && cyclesPerBlock > 0)
  function validateRecord(row) {
    assert(Array.isArray(row.before) && row.before.length > 0 && Array.isArray(row.after))
    assert(Array.isArray(row.changes) && row.before.length === row.after.length && row.before.length === row.changes.length)
    const seen = new Set()
    let total = 0
    for (const first of row.before) {
      assert(Number.isSafeInteger(first.pid) && first.pid > 0 && !seen.has(first.pid), 'invalid or duplicate PID')
      seen.add(first.pid)
      assert(typeof first.startTicks === 'string' && /^\d+$/.test(first.startTicks), 'invalid process identity')
      assert(Number.isFinite(first.cpuSeconds) && first.cpuSeconds >= 0)
      assert(Number.isFinite(first.workingSetBytes) && first.workingSetBytes >= 0)
      const matches = row.after.filter(item => item.pid === first.pid)
      const changes = row.changes.filter(item => item.pid === first.pid)
      assert(matches.length === 1 && changes.length === 1, 'process set mismatch')
      const last = matches[0], change = changes[0]
      assert.equal(last.startTicks, first.startTicks, 'PID reused')
      assert.equal(change.startTicks, first.startTicks, 'change identity mismatch')
      assert(Number.isFinite(last.cpuSeconds) && last.cpuSeconds >= first.cpuSeconds, 'CPU counter regressed')
      assert(Number.isFinite(last.workingSetBytes) && last.workingSetBytes >= 0)
      const delta = last.cpuSeconds - first.cpuSeconds
      assert(Number.isFinite(change.cpuSeconds) && Math.abs(change.cpuSeconds - delta) < 1e-9, 'incorrect process CPU delta')
      total += delta
    }
    assert(Number.isFinite(row.cpuSeconds) && Math.abs(row.cpuSeconds - total) < 1e-9, 'incorrect total CPU delta')
  }
  const workflows = rows.filter(row => row.kind === 'native-resource')
  assert.equal(workflows.length, blocks * cyclesPerBlock, 'native workflow count')
  for (let block = 0; block < blocks; block++) for (let index = 0; index < cyclesPerBlock; index++) {
    const matching = workflows.filter(row => row.block === block && row.index === index)
    assert.equal(matching.length, 1, `native workflow ${block}:${index}`)
    validateRecord(matching[0])
  }
  const idle = rows.filter(row => row.kind === 'native-idle')
  assert.equal(idle.length, blocks, 'native idle count')
  for (let block = 0; block < blocks; block++) {
    const matching = idle.filter(row => row.block === block)
    assert.equal(matching.length, 1, `native idle ${block}`)
    validateRecord(matching[0])
  }
  return { workflows: workflows.length, idle: idle.length }
}
