import { expect, it } from 'vitest'
import { compareAvailability, parseAvailabilitySettings } from '../../../src/cloudflare/stage0/volunteer/availability-time'

const compare = (weekly: { weekday: number; start: number; end: number }[], start: string, end: string,
  overrides: { date: string; hours: { start: number; end: number } | null }[] = []) =>
  compareAvailability(parseAvailabilitySettings({ timeZone: 'America/New_York', weekly, overrides }), Date.parse(start), Date.parse(end))

it('honors the spring-forward skip and the exact end of an available wall-clock window', () => {
  const weekly = [{ weekday: 0, start: 90, end: 210 }]
  expect(compare(weekly, '2026-03-08T06:30:00Z', '2026-03-08T07:30:00Z')).toBe('fits')
  expect(compare(weekly, '2026-03-08T06:30:00Z', '2026-03-08T07:30:00.001Z')).toBe('conflicts')
})

it('evaluates both occurrences of the fall-back hour and a full-date override', () => {
  const weekly = [{ weekday: 0, start: 75, end: 120 }]
  expect(compare(weekly, '2026-11-01T05:15:00Z', '2026-11-01T05:45:00Z')).toBe('fits')
  expect(compare(weekly, '2026-11-01T06:15:00Z', '2026-11-01T06:45:00Z')).toBe('fits')
  expect(compare(weekly, '2026-11-01T05:15:00Z', '2026-11-01T06:45:00Z')).toBe('conflicts')
  expect(compare(weekly, '2026-11-01T05:15:00Z', '2026-11-01T05:45:00Z', [{ date: '2026-11-01', hours: null }])).toBe('conflicts')
})

it('uses the local date across midnight and overrides rather than extending weekly hours', () => {
  const weekly = [{ weekday: 0, start: 1380, end: 1440 }, { weekday: 1, start: 0, end: 60 }]
  expect(compare(weekly, '2026-12-07T04:00:00Z', '2026-12-07T06:00:00Z')).toBe('fits')
  expect(compare(weekly, '2026-12-07T04:00:00Z', '2026-12-07T06:00:00Z',
    [{ date:'2026-12-07', hours: { start: 15, end: 60 } }])).toBe('conflicts')
  expect(compare([], '2026-12-07T05:15:00Z', '2026-12-07T06:00:00Z',
    [{ date:'2026-12-07', hours: { start: 15, end: 60 } }])).toBe('fits')
})

it('validates time zones, intervals, and actual unique calendar dates', () => {
  const settings = { timeZone: 'UTC', weekly: [], overrides: [] }
  for (const malformed of [
    { ...settings, timeZone: 'Invalid/Zone' },
    { ...settings, weekly: [{ weekday: 1, start: 60, end: 120 }, { weekday: 1, start: 119, end: 160 }] },
    { ...settings, weekly: [{ weekday: 0, start: 23 * 60, end: 60 }] },
    { ...settings, overrides: [{ date: '2026-02-30', hours: null }] },
    { ...settings, overrides: [{ date: '2026-02-28', hours: null }, { date: '2026-02-28', hours: null }] },
  ]) {
    expect(() => parseAvailabilitySettings(malformed)).toThrow('invalid_input')
  }
})
