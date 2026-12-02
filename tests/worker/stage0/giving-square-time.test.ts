import { expect, it } from 'vitest'
import { squareTimestampNanos } from '../../../src/cloudflare/stage0/giving/square-time'
it('compares equivalent offsets and retains nanoseconds without normalizing invalid dates',()=>{
  expect(squareTimestampNanos('2026-01-01T00:00:00.000000001Z')).toBe(squareTimestampNanos('2025-12-31T19:00:00.000000001-05:00'))
  expect(squareTimestampNanos('2026-01-01T00:00:00.000000002Z') > squareTimestampNanos('2026-01-01T00:00:00.000000001Z')).toBe(true)
  for (const value of ['2026-02-29T00:00:00Z','2026-13-01T00:00:00Z','2026-01-01T24:00:00Z','2026-01-01T00:00:00+25:00','2026-01-01','']) expect(()=>squareTimestampNanos(value)).toThrow()
  expect(()=>squareTimestampNanos('2024-02-29T00:00:00Z')).not.toThrow()
})
