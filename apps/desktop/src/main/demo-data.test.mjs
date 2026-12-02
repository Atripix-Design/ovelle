import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seedDemoWorkspace } from './demo-data.ts'

async function seedAt(t, date) {
  t.mock.timers.setTime(date.getTime())
  const occurrences = []
  let id = 0
  await seedDemoWorkspace(async input => {
    if (input.operation === 'createOrganization') return { id: 'org', initialScope: { programId: 'program', locationId: 'location' } }
    if (input.operation === 'eventDrafts') return { events: [{ id: 'event', title: 'Community Pantry Distribution' }] }
    if (input.operation === 'createOccurrence') occurrences.push(input)
    return { id: String(++id) }
  }, {})
  return occurrences
}

test('demo dates retain their events when opened on consecutive days and across months', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 1, 8).getTime() })
  const first = await seedAt(t, new Date(2026, 11, 1, 8))
  const second = await seedAt(t, new Date(2026, 11, 2, 8))
  const onDate = (occurrences, year, month, day) => occurrences.find(item => {
    const date = new Date(item.startsAt)
    return date.getFullYear() === year && date.getMonth() === month && date.getDate() === day
  })
  assert.equal(onDate(first, 2026, 11, 1).title, 'Community Pantry Distribution')
  assert.equal(onDate(first, 2026, 11, 2).title, 'Inventory Count')
  assert.equal(onDate(second, 2026, 11, 2).title, 'Inventory Count')
  const yearEnd = await seedAt(t, new Date(2026, 11, 31, 8))
  const newYear = await seedAt(t, new Date(2027, 0, 1, 8))
  assert.equal(onDate(yearEnd, 2027, 0, 1).title, onDate(newYear, 2027, 0, 1).title)
})
