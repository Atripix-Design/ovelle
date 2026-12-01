export function shiftDay(date: Date, days: number) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
}

export function startOfMonth(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

export function shiftMonth(date: Date, months: number) {
  return new Date(date.getFullYear(), date.getMonth() + months, 1)
}

export function monthGrid(month: Date) {
  const first = startOfMonth(month)
  const offset = (first.getDay() + 6) % 7
  const days = Math.round((Date.UTC(first.getFullYear(), first.getMonth() + 1, 1) - Date.UTC(first.getFullYear(), first.getMonth(), 1)) / 86400000)
  return Array.from({ length: Math.ceil((offset + days) / 7) }, (_, row) =>
    Array.from({ length: 7 }, (_, col) => shiftDay(first, row * 7 + col - offset)))
}

export function localDateTime(value: number | null | undefined) {
  if (value == null) return ''
  const date = new Date(value)
  return new Date(value - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

/** Reject partial values, overflow (24:00), and times skipped by a DST transition. */
export function localDateTimeMs(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return NaN
  const time = new Date(value).getTime()
  return Number.isFinite(time) && localDateTime(time) === value ? time : NaN
}
