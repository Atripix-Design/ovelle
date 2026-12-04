import { secretDigest } from '../auth/secrets'
import type { CommandContext } from '../contracts'
import { latestPlacementNotice, type PlacementNotice } from './placement-notices'

const encoder = new TextEncoder()

function text(value: string) {
  return value.replaceAll('\\', '\\\\').replace(/\r\n|\r|\n/g, '\\n')
    .replace(/[\p{Cc}]/gu, ' ').replace(/[;,]/g, '\\$&')
}

function folded(line: string) {
  let byteCount = 0
  let output = ''
  for (const character of line) {
    const bytes = encoder.encode(character).length
    if (byteCount + bytes > 75) {
      output += '\r\n '
      byteCount = 1
    }
    output += character
    byteCount += bytes
  }
  return output
}

function timestamp(value: number) {
  return new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

async function calendarEvent(origin: string, placementId: string, notice: PlacementNotice) {
  const uid = await secretDigest(JSON.stringify(['ovelle-placement-calendar-v1', origin, placementId]))
  return [
    'BEGIN:VEVENT',
    `UID:${uid}@${new URL(origin).hostname}`,
    `SEQUENCE:${notice.sequence}`,
    `DTSTAMP:${timestamp(notice.occurredAt)}`,
    `DTSTART:${timestamp(notice.startsAt)}`,
    `DTEND:${timestamp(notice.endsAt)}`,
    `STATUS:${notice.kind === 'canceled' ? 'CANCELLED' : 'CONFIRMED'}`,
    `SUMMARY:${text(notice.title)}`,
    `LOCATION:${text(notice.location)}`,
    `URL:${origin}/volunteer`,
    'END:VEVENT',
  ]
}

export async function serializePlacementCalendar(origin: string, entries: (PlacementNotice & { placementId: string })[]) {
  const events = await Promise.all(entries.map(entry => calendarEvent(origin, entry.placementId, entry)))
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Ovelle//Volunteer shifts//EN',
    'CALSCALE:GREGORIAN',
    ...events.flat(),
    'END:VCALENDAR',
    '',
  ].map(folded).join('\r\n')
}

export async function exportPlacementCalendar(ctx: CommandContext, placementId: string) {
  const notice = await latestPlacementNotice(ctx, placementId)
  return serializePlacementCalendar(ctx.config.origin, [{ ...notice, placementId }])
}
