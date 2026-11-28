import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { closeSync, constants, lstatSync, openSync } from 'node:fs'

/** D1 accepts ?NNN aliases, while older Node SQLite versions require anonymous
 * positional bindings. Expand aliases without touching quoted SQL or comments. */
function expandBindings(sql: string, values: SQLInputValue[]) {
  let output = '', highest = 0, index = 0
  const expanded: SQLInputValue[] = []
  while (index < sql.length) {
    const c = sql[index], next = sql[index + 1]
    if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c
      output += c; index++
      while (index < sql.length) {
        const part = sql[index++]; output += part
        if (part === close) {
          if (close !== ']' && sql[index] === close) { output += sql[index++]; continue }
          break
        }
      }
    } else if ((c === '-' && next === '-') || (c === '/' && next === '*')) {
      const end = c === '-' ? sql.indexOf('\n', index + 2) : sql.indexOf('*/', index + 2)
      const limit = end < 0 ? sql.length : end + (c === '-' ? 1 : 2)
      output += sql.slice(index, limit); index = limit
    } else if (c === '?') {
      let end = index + 1
      while (end < sql.length && /[0-9]/.test(sql[end])) end++
      const ordinal = end === index + 1 ? highest + 1 : Number(sql.slice(index + 1, end))
      if (!Number.isSafeInteger(ordinal) || ordinal < 1 || ordinal > values.length) throw new Error('Invalid SQL bindings')
      highest = Math.max(highest, ordinal); expanded.push(values[ordinal - 1]); output += '?'; index = end
    } else { output += c; index++ }
  }
  if (highest !== values.length) throw new Error('Invalid SQL bindings')
  return { sql: output, values: expanded }
}

/** Minimal D1-compatible adapter for the fixed application SQL. No renderer input
 * is ever accepted as SQL. A batch is committed or rolled back as one unit. */
export function openLocalDatabase(path: string) {
  // Create new data privately and refuse a pre-existing symlink or directory.
  // Never replace or reset a previously created workspace.
  if (path !== ':memory:') {
    try { closeSync(openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR, 0o600)) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    if (!lstatSync(path).isFile()) throw new Error('Local workspace path is not a regular file')
  }
  const sqlite = new DatabaseSync(path)
  sqlite.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;')

  class Statement {
    readonly sql: string
    readonly values: SQLInputValue[]
    constructor(sql: string, values: SQLInputValue[] = []) { this.sql = sql; this.values = values }
    bind(...values: SQLInputValue[]) { return new Statement(this.sql, values) }
    execute() {
      const query = expandBindings(this.sql, this.values)
      const statement = sqlite.prepare(query.sql)
      const results = statement.all(...query.values)
      return { results, success: true, meta: { changes: sqlite.prepare('SELECT changes() AS changes').get()?.changes ?? 0 } }
    }
    async all() { return this.execute() }
    async run() { return this.execute() }
    async first(column?: string) {
      const query = expandBindings(this.sql, this.values)
      const row = sqlite.prepare(query.sql).get(...query.values)
      if (!row) return null
      if (column === undefined) return row
      if (!Object.hasOwn(row, column)) throw new Error('Column not found')
      return row[column]
    }
  }
  return {
    prepare(sql: string) { return new Statement(sql) },
    async batch(statements: Statement[]) {
      sqlite.exec('BEGIN IMMEDIATE')
      try {
        const results = statements.map(statement => statement.execute())
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
    /** Migrations are supplied by the packaged application, not the renderer.
     * Previously applied files are immutable; a mismatch fails without writes. */
    migrate(migrations: { name: string; sql: string }[]) {
      sqlite.exec('CREATE TABLE IF NOT EXISTS local_schema_migrations (name TEXT PRIMARY KEY, digest TEXT NOT NULL)')
      const existing = sqlite.prepare('SELECT name, digest FROM local_schema_migrations ORDER BY name').all()
      const expected = migrations.map(item => ({ name: item.name, digest: createHash('sha256').update(item.sql).digest('hex') }))
      if (new Set(expected.map(item => item.name)).size !== expected.length || existing.some((item, index) => item.name !== expected[index]?.name || item.digest !== expected[index]?.digest)) {
        throw new Error('Local workspace schema does not match this application')
      }
      sqlite.exec('BEGIN IMMEDIATE')
      try {
        for (let index = existing.length; index < migrations.length; index++) {
          sqlite.exec(migrations[index].sql)
          sqlite.prepare('INSERT INTO local_schema_migrations(name,digest) VALUES(?,?)').run(expected[index].name, expected[index].digest)
        }
        sqlite.exec('COMMIT')
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
    close() { sqlite.close() },
  }
}
