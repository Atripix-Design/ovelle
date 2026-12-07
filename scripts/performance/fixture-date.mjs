// Use a user-selected local calendar date across all comparison stages.
export function parseFixtureDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Set OVELLE_BENCH_FIXTURE_DATE to YYYY-MM-DD')
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day, 12)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) throw new Error('Invalid fixture calendar date')
  return date
}

export function assertRunDate(value, now = new Date()) {
  parseFixtureDate(value)
  const local = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
  if (value !== local) throw new Error(`Run date ${local} does not match fixture date ${value}; rolling report window changed`)
}
