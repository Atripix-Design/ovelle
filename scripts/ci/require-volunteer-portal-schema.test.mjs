import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { assertVolunteerPortalSchema, query } from './require-volunteer-portal-schema.mjs'

test('hosted delivery checks the migration and actual partial unique placement indexes', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE d1_migrations(name TEXT PRIMARY KEY)')
    const result = () => [{ success: true, results: db.prepare(query).all() }]
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(readFileSync(new URL('../../migrations/0028_volunteer_portal.sql', import.meta.url), 'utf8'))
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec("INSERT INTO d1_migrations(name) VALUES ('0028_volunteer_portal.sql')")
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(readFileSync(new URL('../../migrations/0029_volunteer_recruitment.sql', import.meta.url), 'utf8'))
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec("INSERT INTO d1_migrations(name) VALUES ('0029_volunteer_recruitment.sql')")
    assert.doesNotThrow(() => assertVolunteerPortalSchema(result()))
    db.exec(`DROP INDEX volunteer_portal_account_placement;
      CREATE INDEX volunteer_portal_account_placement ON volunteer_portal_invitations(organization_id, occurrence_id, account_id)
        WHERE assignment_id IS NOT NULL`)
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    assert.throws(() => assertVolunteerPortalSchema([{ success: false }]), /Cannot verify/)
  } finally {
    db.close()
  }
})
