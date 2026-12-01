import { expect, it } from 'vitest'
import { nextGivingDate } from './givingSchedule'

it('keeps monthly commitments anchored across short months',()=>{
  expect(nextGivingDate('2026-01-31',1,'month','2026-02-01')).toBe('2026-02-28')
  expect(nextGivingDate('2026-01-31',1,'month','2026-03-01')).toBe('2026-03-31')
  expect(nextGivingDate('2026-01-31',1,'month','2026-03-31')).toBe('2026-03-31')
})

it('handles leap years, weekly intervals, future starts and invalid dates',()=>{
  expect(nextGivingDate('2024-02-29',1,'year','2025-01-01')).toBe('2025-02-28')
  expect(nextGivingDate('2024-02-29',1,'year','2028-01-01')).toBe('2028-02-29')
  expect(nextGivingDate('2026-01-01',2,'week','2026-01-03')).toBe('2026-01-15')
  expect(nextGivingDate('2027-01-01',1,'month','2026-01-01')).toBe('2027-01-01')
  expect(nextGivingDate('2026-02-30',1,'month','2026-03-01')).toBeNull()
})
