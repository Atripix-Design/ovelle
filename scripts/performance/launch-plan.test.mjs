import assert from 'node:assert/strict'
import { test } from 'node:test'
import { launchPlan } from './launch-plan.mjs'

test('startup samples form four distinct equal blocks', () => {
  const plan = launchPlan(100)
  assert.deepEqual([0, 1, 2, 3].map(block => plan.filter(item => item.block === block).length), [25, 25, 25, 25])
  assert.equal(new Set(plan.map(item => item.index)).size, 100)
  assert.throws(() => launchPlan(21))
  assert.deepEqual([0, 1, 2, 3].map(block => launchPlan(20).filter(item => item.block === block).length), [5, 5, 5, 5])
})
