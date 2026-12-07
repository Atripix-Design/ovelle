import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seedDemoWorkspace } from './demo-data.ts'

async function seedAt(t, date) {
  t.mock.timers.setTime(date.getTime())
  const occurrences = []
  const assignments = new Map()
  const assignedIntervals = new Map()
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
    if (input.operation === 'assign') {
      assignments.set(input.occurrenceId, (assignments.get(input.occurrenceId) ?? 0) + 1)
      const occurrence = occurrences.find(item => item.occurrenceId === input.occurrenceId)
      const prior = assignedIntervals.get(input.personId) ?? []
      assert.ok(prior.every(item => item.startsAt >= occurrence.endsAt || occurrence.startsAt >= item.endsAt), 'A volunteer cannot be assigned overlapping shifts')
      prior.push(occurrence)
      assignedIntervals.set(input.personId, prior)
    }
    const result = { id: String(++id) }
    if (input.operation === 'createGiving') demoGifts.push({ ...input, id: result.id })
    return result
  }, {})
  assert.deepEqual(scope.stripeTestGiftIds, demoGifts.filter(gift => ['Avery Morgan', 'Jordan Park'].includes(gift.supporter)).map(gift => gift.id))
  assert.ok(scope.stripeTestGiftIds.length === 2 && demoGifts.filter(gift => scope.stripeTestGiftIds.includes(gift.id)).every(gift => gift.status === 'received'))
  assert.equal(volunteerCount, 73)
  assert.ok(occurrences.every(item => assignments.get(item.occurrenceId) > 0), 'Every event has assigned volunteers')
  return occurrences
}

test('demo dates retain their events when opened on consecutive days and across months', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 1, 8).getTime() })
  const first = await seedAt(t, new Date(2026, 11, 1, 8))
  const second = await seedAt(t, new Date(2026, 11, 2, 8))
  await seedAt(t, new Date(2026, 11, 6, 19))
  const onDate = (occurrences, year, month, day) => occurrences.find(item => {
    const date = new Date(item.startsAt)
    return date.getFullYear() === year && date.getMonth() === month && date.getDate() === day
  })
  for (const [year, month] of [[2026, 10], [2026, 11], [2027, 0]]) {
    assert.ok(first.filter(item => { const date = new Date(item.startsAt); return date.getFullYear() === year && date.getMonth() === month }).length >= 14)
  }
  assert.equal(onDate(first, 2026, 11, 1).title, 'Community Pantry Distribution')
  assert.equal(onDate(first, 2026, 11, 2).title, 'Inventory Count')
  assert.equal(onDate(second, 2026, 11, 2).title, 'Inventory Count')
  const yearEnd = await seedAt(t, new Date(2026, 11, 31, 8))
  const newYear = await seedAt(t, new Date(2027, 0, 1, 8))
  assert.equal(onDate(yearEnd, 2027, 0, 1).title, onDate(newYear, 2027, 0, 1).title)
  for (let month = 0; month < 12; month++) {
    for (const day of [1, 6, 15, 28]) await seedAt(t, new Date(2027, month, day, 12))
  }
})
