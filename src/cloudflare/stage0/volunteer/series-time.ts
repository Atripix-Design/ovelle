import { Stage0Error } from '../errors'

const day = 86_400_000
export const week = 7 * day
export type ShiftTimes = { startsAt: number; endsAt: number }

/** Encode a local clock reading as UTC solely for calendar arithmetic. */
export function seriesClock(timeZone: string) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone, calendar: 'gregory', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })

  const wallTime = (instant: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, Number(part.value)]))
    const wall = new Date(0)
    wall.setUTCFullYear(parts.year, parts.month - 1, parts.day)
    wall.setUTCHours(parts.hour, parts.minute, parts.second, instant % 1000)
    return wall.getTime()
  }

  function instantAt(wall: number, anchor: number) {
    // Prefer the anchor's offset during a repeated hour. A skipped time has no
    // matching instant, so the entire write fails instead of shifting the time.
    const offsets = [anchor, wall - 2 * day, wall, wall + 2 * day].map(at => wallTime(at) - at)
    const instant = offsets.map(offset => wall - offset).find(at => at >= 0 && wallTime(at) === wall)
    if (instant === undefined) throw new Stage0Error('invalid_input')
    return instant
  }

  function shift(times: ShiftTimes, startDelta: number, endDelta: number): ShiftTimes {
    const start = wallTime(times.startsAt) + startDelta
    const end = wallTime(times.endsAt) + endDelta
    const startsAt = startDelta === 0 ? times.startsAt : instantAt(start, times.startsAt)
    const endsAt = endDelta === 0 ? times.endsAt : instantAt(end, times.endsAt)
    if (end <= start || end - start >= week || endsAt <= startsAt) throw new Stage0Error('invalid_input')
    return { startsAt, endsAt }
  }

  function move(times: ShiftTimes, previous: ShiftTimes, next: ShiftTimes) {
    const start = wallTime(previous.startsAt), nextStart = wallTime(next.startsAt)
    if (Math.floor(start / day) !== Math.floor(nextStart / day)) throw new Stage0Error('invalid_input')
    return shift(times, nextStart - start, wallTime(next.endsAt) - wallTime(previous.endsAt))
  }

  return { shift, move, wallTime }
}
