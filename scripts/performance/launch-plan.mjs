import assert from 'node:assert/strict'

// Keep startup blocks separate from the workflow processes and distribute them evenly.
export function launchPlan(launches, blocks = 4) {
  assert(Number.isSafeInteger(blocks) && blocks > 0)
  assert(Number.isSafeInteger(launches) && launches >= blocks && launches % blocks === 0, 'launches must divide evenly into startup blocks')
  return Array.from({ length: launches }, (_, index) => ({ index, block: Math.floor(index / (launches / blocks)) }))
}
