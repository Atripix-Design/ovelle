import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertRunDate, parseFixtureDate } from './fixture-date.mjs'

test('requires a real explicit calendar date', () => {
  const date = parseFixtureDate('2026-12-06')
  assert.equal(date.getFullYear(), 2026)
  assert.equal(date.getMonth(), 11)
  assert.equal(date.getDate(), 6)
  for (const invalid of [undefined, '2026-02-30', '2026-2-01', '2026-13-01']) assert.throws(() => parseFixtureDate(invalid))
  assert.doesNotThrow(() => assertRunDate('2026-12-06', new Date(2026, 11, 6, 23, 59)))
  assert.throws(() => assertRunDate('2026-12-06', new Date(2026, 11, 7)))
})
