import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seedDemoWorkspace } from './demo-data.ts'

async function seedAt(t, date) {
  t.mock.timers.setTime(date.getTime())
  const occurrences = []
  const assignments = new Map()
  let volunteerCount = 0
  let id = 0
  const demoGifts = []
  const scope = await seedDemoWorkspace(async input => {
    if (input.operation === 'createOrganization') return { id: 'org', initialScope: { programId: 'program', locationId: 'location' } }
    if (input.operation === 'eventDrafts') return { events: [{ id: 'event', title: 'Community Pantry Distribution' }] }
    if (input.operation === 'createVolunteer') volunteerCount++
    if (input.operation === 'createOccurrence') {
      const occurrenceId = String(id + 1)
      occurrences.push({ ...input, occurrenceId })
    }
    if (input.operation === 'assign') assignments.set(input.occurrenceId, (assignments.get(input.occurrenceId) ?? 0) + 1)
    const result = { id: String(++id) }
    if (input.operation === 'createGiving') demoGifts.push({ ...input, id: result.id })
    return result
  }, {})
  assert.deepEqual(scope.stripeTestGiftIds, demoGifts.filter(gift => ['Avery Morgan', 'Jordan Park'].includes(gift.supporter)).map(gift => gift.id))
  assert.ok(scope.stripeTestGiftIds.length === 2 && demoGifts.filter(gift => scope.stripeTestGiftIds.includes(gift.id)).every(gift => gift.status === 'received'))
  assert.equal(volunteerCount, 50)
  assert.ok(occurrences.every(item => assignments.get(item.occurrenceId) > 0), 'Every event has assigned volunteers')
  return occurrences
}

test('demo Stripe examples reference only seeded received gifts', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 1, 8).getTime() })
  await seedAt(t, new Date(2026, 11, 1, 8))
})
