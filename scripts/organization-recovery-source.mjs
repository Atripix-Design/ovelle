const sourceTable = 'ovelle_scheduled_source'
const sourceSchema = `CREATE TABLE ${sourceTable} (
  id INTEGER PRIMARY KEY CHECK (id=1),
  utc_date TEXT NOT NULL CHECK(length(utc_date)=10),
  archive BLOB NOT NULL
) STRICT`

export function requireBackupDay(day) {
  const midnight = new Date(`${day}T00:00:00.000Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(+midnight) || midnight.toISOString().slice(0, 10) !== day) {
    throw new Error('Select a valid UTC snapshot date (YYYY-MM-DD).')
  }
}

/** Private handoff format for an already owner-checked, scoped recovery archive. */
export function writeScheduledSource(database, day, archive) {
  database.exec(sourceSchema)
  database.prepare(`INSERT INTO ${sourceTable} VALUES (1,?,?)`).run(day, archive)
}

/** An ordinary detached SQLite snapshot still uses the recovery authority checks. */
export function readScheduledSource(database, day, maximumBytes) {
  const table = database.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(sourceTable)
  if (!table) return null
  if (table.sql !== sourceSchema || database.prepare('SELECT count(*) AS count FROM sqlite_schema').get().count !== 1) {
    throw new Error('Prepared backup source has an unexpected schema.')
  }
  const { count, matchesDate, size } = database.prepare(`SELECT count(*) AS count,
    min(utc_date=?) AS matchesDate, max(length(archive)) AS size FROM ${sourceTable}`).get(day)
  if (count !== 1 || matchesDate !== 1 || size < 1 || size > maximumBytes) {
    throw new Error('Prepared backup source does not match the UTC date or archive size.')
  }
  return Buffer.from(database.prepare(`SELECT archive FROM ${sourceTable} WHERE id=1`).get().archive)
}
