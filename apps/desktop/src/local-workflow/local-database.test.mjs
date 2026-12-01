import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLocalDatabase } from './local-database.ts'

test('local database persists committed data and rolls back a failed batch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ovelle-local-db-'))
  try {
    const path = join(dir, 'workspace.sqlite')
    const db = openLocalDatabase(path)
    if (process.platform !== 'win32') assert.equal((await lstat(path)).mode & 0o777, 0o600)
    const migrations = [{ name: '0001.sql', sql: 'CREATE TABLE parent(id TEXT PRIMARY KEY); CREATE TABLE child(id TEXT PRIMARY KEY, parent TEXT REFERENCES parent(id));' }]
    db.migrate(migrations)
    const aliases = await db.prepare("SELECT ?2 AS second, ?1 AS first, ?1 AS again, '?' AS literal /* ?77 */ -- ?88\n").bind('a', 'b').first()
    assert.deepEqual({ ...aliases }, { second: 'b', first: 'a', again: 'a', literal: '?' })
    const mixed = await db.prepare('SELECT ? AS first, ?2 AS second, ? AS third').bind('a', 'b', 'c').first()
    assert.deepEqual({ ...mixed }, { first: 'a', second: 'b', third: 'c' })
    await db.batch([db.prepare('INSERT INTO parent VALUES(?)').bind('p'), db.prepare('INSERT INTO child VALUES(?,?)').bind('c', 'p')])
    await assert.rejects(db.batch([db.prepare('INSERT INTO parent VALUES(?)').bind('other'), db.prepare('INSERT INTO child VALUES(?,?)').bind('bad', 'missing')]))
    assert.equal(await db.prepare('SELECT count(*) AS count FROM parent').first('count'), 1)
    db.close()
    const reopened = openLocalDatabase(path)
    reopened.migrate(migrations)
    assert.throws(() => reopened.migrate([{ ...migrations[0], sql: 'DROP TABLE parent;' }]), /schema does not match/)
    assert.equal(await reopened.prepare('SELECT parent FROM child WHERE id=?').bind('c').first('parent'), 'p')
    assert.equal(await reopened.prepare('SELECT id FROM parent WHERE id=?').bind('other').first(), null)
    reopened.close()
    if (process.platform !== 'win32') {
      const link = join(dir, 'linked.sqlite')
      await symlink(path, link)
      assert.throws(() => openLocalDatabase(link), /not a regular file/)
    }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a failed local upgrade rolls back schema and leaves existing records intact', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ovelle-local-upgrade-'))
  try {
    const path = join(dir, 'workspace.sqlite')
    const initial = { name: '0001.sql', sql: 'CREATE TABLE records(id TEXT PRIMARY KEY, value TEXT NOT NULL);' }
    const db = openLocalDatabase(path)
    db.migrate([initial])
    await db.prepare('INSERT INTO records VALUES(?, ?)').bind('existing', 'preserve me').run()
    assert.throws(() => db.migrate([initial, { name: '0002.sql', sql: 'ALTER TABLE records ADD COLUMN note TEXT; INSERT INTO missing_table VALUES(1);' }]))
    assert.equal(await db.prepare('SELECT value FROM records WHERE id=?').bind('existing').first('value'), 'preserve me')
    assert.equal(await db.prepare("SELECT count(*) AS n FROM pragma_table_info('records') WHERE name='note'").first('n'), 0)
    assert.equal(await db.prepare('SELECT count(*) AS n FROM local_schema_migrations').first('n'), 1)
    db.close()
    const reopened = openLocalDatabase(path)
    reopened.migrate([initial, { name: '0002.sql', sql: 'ALTER TABLE records ADD COLUMN note TEXT;' }])
    assert.equal(await reopened.prepare('SELECT value FROM records WHERE id=?').bind('existing').first('value'), 'preserve me')
    assert.equal(await reopened.prepare("SELECT count(*) AS n FROM pragma_table_info('records') WHERE name='note'").first('n'), 1)
    reopened.close()
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('the packaged application migrations initialize and reopen a local workspace', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ovelle-local-migrations-'))
  try {
    const root = new URL('../../../../migrations/', import.meta.url)
    const names = (await readdir(root)).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort()
    const migrations = await Promise.all(names.map(async name => ({ name, sql: await readFile(new URL(name, root), 'utf8') })))
    const path = join(dir, 'workspace.sqlite')
    const db = openLocalDatabase(path)
    // Rehearse an upgrade from the preceding real schema, retaining user data.
    const migrationIndex = migrations.findIndex(item => item.name === '0019_onboarding_event_drafts.sql')
    assert.ok(migrationIndex > 0)
    const prior = migrations.slice(0, migrationIndex)
    db.migrate(prior)
    await db.prepare('INSERT INTO download_email_limits(key,count,expires_at) VALUES(?,?,?)').bind('upgrade-sentinel', 7, 123456).run()
    db.migrate(migrations)
    assert.equal(await db.prepare('SELECT count FROM download_email_limits WHERE key=?').bind('upgrade-sentinel').first('count'), 7)
    assert.equal(await db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='volunteer_occurrences'").first('n'), 1)
    db.close()
    const reopened = openLocalDatabase(path)
    reopened.migrate(migrations)
    reopened.close()
  } finally { await rm(dir, { recursive: true, force: true }) }
})
