import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { seriesClock } from './series-time'

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const maxEntries = 14
type Hours = { start: number; end: number }
type WeeklyWindow = Hours & { weekday: number }
type DatedOverride = { date: string; hours: Hours | null }
export type AvailabilitySettings = { timeZone: string; weekly: WeeklyWindow[]; overrides: DatedOverride[] }
export type AvailabilityStatus = 'fits' | 'conflicts' | 'unknown'

function invalid(): never { throw new Stage0Error('invalid_input') }

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) return invalid()
  return value
}

function readHours(startValue: unknown, endValue: unknown): Hours {
  const start = integer(startValue, 0, 1439), end = integer(endValue, 1, 1440)
  if (start >= end) return invalid()
  return { start, end }
}

function dateKey(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return invalid()
  const instant = Date.parse(value)
  if (Number.isNaN(instant) || new Date(instant).toISOString().slice(0, 10) !== value) return invalid()
  return value
}

export function parseAvailabilitySettings(value: unknown): AvailabilitySettings {
  const { timeZone, weekly, overrides } = exactObject(value, ['timeZone','weekly','overrides'], true)
  if (typeof timeZone !== 'string' || timeZone.length > 100 || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)*$/.test(timeZone) ||
    !Array.isArray(weekly) || weekly.length > maxEntries || !Array.isArray(overrides) || overrides.length > maxEntries) return invalid()
  try { seriesClock(timeZone) } catch { return invalid() }
  const windows = weekly.map(item => {
    const { weekday, start, end } = exactObject(item, ['weekday','start','end'], true)
    return { weekday: integer(weekday, 0, 6), ...readHours(start, end) }
  }).sort((a, b) => a.weekday - b.weekday || a.start - b.start)
  for (let index = 1; index < windows.length; index++) {
    const left = windows[index - 1], right = windows[index]
    if (left.weekday === right.weekday && left.end > right.start) return invalid()
  }
  const dates = overrides.map(item => {
    const { date, hours } = exactObject(item, ['date','hours'], true)
    if (hours === null) return { date: dateKey(date), hours: null }
    const { start, end } = exactObject(hours, ['start','end'], true)
    return { date: dateKey(date), hours: readHours(start, end) }
  }).sort((a, b) => a.date.localeCompare(b.date))
  if (new Set(dates.map(item => item.date)).size !== dates.length) return invalid()
  return { timeZone, weekly: windows, overrides: dates }
}

/** Compare the entire half-open shift to the volunteer's interpreted local hours.
 * A DST discontinuity starts a new wall-clock segment, so all of a repeated hour
 * is evaluated and a skipped hour never adds a phantom conflict.
 */
export function compareAvailability(settings: AvailabilitySettings, startsAt: number, endsAt: number): AvailabilityStatus {
  if (startsAt < 0 || endsAt <= startsAt || endsAt - startsAt > 31 * day || endsAt > 253_402_300_799_999) return 'unknown'
  const { wallTime } = seriesClock(settings.timeZone)
  const overrides = new Map(settings.overrides.map(override => [override.date, override.hours]))
  let instant = startsAt
  while (instant < endsAt) {
    const wall = wallTime(instant), offset = wall - instant
    const localDate = new Date(wall)
    const date = localDate.toISOString().slice(0, 10)
    const wallDay = Math.floor(wall / day) * day
    const localMinutes = (wall - wallDay) / minute
    const hours = overrides.has(date) ? overrides.get(date)
      : settings.weekly.find(window => window.weekday === localDate.getUTCDay() && window.start <= localMinutes && window.end > localMinutes)
    if (!hours || hours.start > localMinutes || hours.end <= localMinutes) return 'conflicts'
    let next = Math.min(endsAt, instant + hour, wallDay + hours.end * minute - offset)
    if (wallTime(next - 1) - (next - 1) !== offset) {
      let lower = instant, upper = next - 1
      while (upper - lower > 1) {
        const middle = Math.floor((lower + upper) / 2)
        if (wallTime(middle) - middle === offset) lower = middle
        else upper = middle
      }
      next = upper
    }
    instant = next
  }
  return 'fits'
}
