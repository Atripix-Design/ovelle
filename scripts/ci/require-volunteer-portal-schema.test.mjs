import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { assertVolunteerPortalSchema, query } from './require-volunteer-portal-schema.mjs'

test('hosted delivery checks volunteer workflow migrations and schema protections', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const migrationDir = new URL('../../migrations/', import.meta.url)
    const migrate = name => db.exec(readFileSync(new URL(name, migrationDir), 'utf8'))
    db.exec('CREATE TABLE d1_migrations(name TEXT PRIMARY KEY)')
    for (const name of readdirSync(migrationDir).filter(name => /^00\d\d_.*\.sql$/.test(name) && name < '0028').sort()) migrate(name)
    const result = () => [{ success: true, results: db.prepare(query).all() }]
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    migrate('0028_volunteer_portal.sql')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec("INSERT INTO d1_migrations(name) VALUES ('0028_volunteer_portal.sql')")
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    migrate('0029_volunteer_recruitment.sql')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec("INSERT INTO d1_migrations(name) VALUES ('0029_volunteer_recruitment.sql')")
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    migrate('0030_volunteer_placement_notices.sql')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec("INSERT INTO d1_migrations(name) VALUES ('0030_volunteer_placement_notices.sql')")
    const recordMigration = db.prepare('INSERT INTO d1_migrations(name) VALUES (?)')
    for (const name of ['0031_volunteer_shift_series.sql', '0032_volunteer_group_bookings.sql', '0033_volunteer_import_batches.sql', '0034_volunteer_documents.sql', '0035_volunteer_group_signup.sql', '0036_volunteer_email_delivery.sql', '0038_group_signup_policy.sql', '0039_volunteer_recognition.sql', '0040_participation_assistant_turns.sql', '0041_volunteer_intake_forms.sql', '0042_volunteer_availability.sql', '0043_restricted_incidents.sql', '0044_volunteer_accommodations.sql', '0045_volunteer_support.sql', '0046_staff_continuity.sql', '0047_staff_continuity_work_types.sql', '0048_volunteer_replacement_links.sql', '0049_volunteer_intake_reviews.sql', '0050_volunteer_group_change_requests.sql', '0051_volunteer_group_capacity_increases.sql', '0052_volunteer_group_moves.sql', '0053_volunteer_calendar_subscriptions.sql', '0054_volunteer_reminder_offers.sql']) {
      assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
      migrate(name)
      assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
      recordMigration.run(name)
    }
    const reviewGuard = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_intake_review_no_update'").get().sql
    db.exec('DROP TRIGGER volunteer_intake_review_no_update')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(reviewGuard)
    db.exec('DROP INDEX participation_assistant_turns_month')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec('CREATE INDEX participation_assistant_turns_month ON participation_assistant_turns(organization_id,month_utc)')
    const responseGuard = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_intake_response_no_update'").get().sql
    db.exec('DROP TRIGGER volunteer_intake_response_no_update')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(responseGuard)
    const linkage = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_availability_links'").get().sql
    db.exec('DROP VIEW volunteer_availability_links')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(linkage)
    const incidentGuard = db.prepare("SELECT sql FROM sqlite_master WHERE name='incident_reviews_no_delete'").get().sql
    db.exec('DROP TRIGGER incident_reviews_no_delete')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(incidentGuard)
    const accommodationGuard = db.prepare("SELECT sql FROM sqlite_master WHERE name='accommodation_responses_no_update'").get().sql
    db.exec('DROP TRIGGER accommodation_responses_no_update')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(accommodationGuard)
    const supportAuditGuard = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_support_update_no_delete'").get().sql
    db.exec('DROP TRIGGER volunteer_support_update_no_delete')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(supportAuditGuard)
    assert.doesNotThrow(() => assertVolunteerPortalSchema(result()))
    const groupMoveGuard = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_group_move_transition'").get().sql
    db.exec('DROP TRIGGER volunteer_group_move_transition')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(groupMoveGuard)
    const capacityIncreaseGuard = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_group_capacity_increase'").get().sql
    db.exec('DROP TRIGGER volunteer_group_capacity_increase')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(capacityIncreaseGuard)
    const groupChangeGuard = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_group_change_transition'").get().sql
    db.exec('DROP TRIGGER volunteer_group_change_transition')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(groupChangeGuard)
    const replacementGuard = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_replacement_link_matches_offer'").get().sql
    db.exec('DROP TRIGGER volunteer_replacement_link_matches_offer')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(replacementGuard)
    const signupCutoffGuard = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_group_signup_cutoff_no_update'").get().sql
    db.exec('DROP TRIGGER volunteer_group_signup_cutoff_no_update')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(signupCutoffGuard)
    db.exec('DROP INDEX volunteer_group_signup_pending')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(`CREATE INDEX volunteer_group_signup_pending ON volunteer_group_signup_requests(link_id,created_at,id)
      WHERE placement_id IS NULL`)
    assert.doesNotThrow(() => assertVolunteerPortalSchema(result()))
    db.exec(`DROP INDEX volunteer_portal_account_placement;
      CREATE INDEX volunteer_portal_account_placement ON volunteer_portal_invitations(organization_id, occurrence_id, account_id)
        WHERE assignment_id IS NOT NULL`)
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(`DROP INDEX volunteer_portal_account_placement;
      CREATE UNIQUE INDEX volunteer_portal_account_placement ON volunteer_portal_invitations(organization_id, occurrence_id, account_id)
        WHERE assignment_id IS NOT NULL`)
    assert.doesNotThrow(() => assertVolunteerPortalSchema(result()))
    const documentReviewGuard = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_document_acknowledgement_no_delete'").get().sql
    db.exec('DROP TRIGGER volunteer_document_acknowledgement_no_delete')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(documentReviewGuard)
    db.exec(`DROP INDEX volunteer_email_outbox_event;
      CREATE INDEX volunteer_email_outbox_event ON volunteer_email_outbox(organization_id,assignment_id,kind,event_key)`)
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(`DROP INDEX volunteer_email_outbox_event;
      CREATE UNIQUE INDEX volunteer_email_outbox_event ON volunteer_email_outbox(organization_id,assignment_id,kind,event_key)`)
    assert.doesNotThrow(() => assertVolunteerPortalSchema(result()))
    const offerIndex = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_scheduled_email_offer'").get().sql
    db.exec('DROP INDEX volunteer_scheduled_email_offer')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(offerIndex)
    const reminderIndex = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_email_reminder_occurrences'").get().sql
    db.exec('DROP INDEX volunteer_email_reminder_occurrences')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(reminderIndex)
    assert.doesNotThrow(() => assertVolunteerPortalSchema(result()))
    const queueReview = db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_email_queue_review'").get().sql
    db.exec('DROP TRIGGER volunteer_email_queue_review')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(queueReview)
    assert.doesNotThrow(() => assertVolunteerPortalSchema(result()))
    db.exec(`DROP INDEX volunteer_recognition_milestone;
      CREATE INDEX volunteer_recognition_milestone ON volunteer_recognition_outbox(organization_id,person_id,milestone_hours)`)
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    db.exec(`DROP INDEX volunteer_recognition_milestone;
      CREATE UNIQUE INDEX volunteer_recognition_milestone ON volunteer_recognition_outbox(organization_id,person_id,milestone_hours)`)
    assert.doesNotThrow(() => assertVolunteerPortalSchema(result()))
    db.exec('DROP TRIGGER volunteer_placement_canceled')
    assert.throws(() => assertVolunteerPortalSchema(result()), /schema is incomplete/)
    assert.throws(() => assertVolunteerPortalSchema([{ success: false }]), /Cannot verify/)
  } finally {
    db.close()
  }
})

test('the scheduled mail migration leaves the predecessor outbox and its receipts intact', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const migrations = new URL('../../migrations/', import.meta.url)
    const migrate = name => db.exec(readFileSync(new URL(name, migrations), 'utf8'))
    for (const name of readdirSync(migrations).filter(name => /^00\d\d_.*\.sql$/.test(name) && name < '0054').sort()) migrate(name)
    db.exec(`
      INSERT INTO accounts (id,email,display_name,email_verified_at,created_at) VALUES('account','fixture@example.test','Fixture',1,1);
      INSERT INTO organizations (id,name,owner_account_id,created_by_account_id,created_at) VALUES('org','Fixture','account','account',1);
      INSERT INTO programs (id,organization_id,name) VALUES('program','org','Program');
      INSERT INTO locations (id,organization_id,name) VALUES('site','org','Site');
      INSERT INTO volunteer_people VALUES('person','org','Fixture',1);
      INSERT INTO volunteer_occurrences VALUES('shift','org','program','site','Shift',100,200,1,'published');
      INSERT INTO volunteer_role_requirements VALUES('org','shift','role','Role',1);
      INSERT INTO volunteer_assignments VALUES('assignment','org','shift','person','role','canceled',1);
      INSERT INTO volunteer_email_outbox(id,organization_id,assignment_id,recipient_account_id,preference_id,kind,event_key,
        shift_title,service_starts_at,created_at,updated_at,next_attempt_at,state,attempts,provider_message_id)
      VALUES(12,'org','assignment','account','preference','shift_canceled','1','Shift',100,1,2,2,'accepted',1,'fixture-receipt'),
        (13,'org','assignment','account','preference','shift_confirmed','0','Shift',100,1,2,3,'retry',1,NULL),
        (14,'org','assignment','account','preference','shift_changed','2','Shift',100,1,2,2,'sending',1,NULL);
    `)
    const snapshot = () => db.prepare(`SELECT id,organization_id,assignment_id,recipient_account_id,preference_id,kind,event_key,
      shift_title,service_starts_at,approved_minutes,created_at,updated_at,next_attempt_at,attempts,state,provider_message_id
      FROM volunteer_email_outbox ORDER BY id`).all()
    const existing = snapshot()
    const oldOutbox = () => db.prepare("SELECT sql FROM sqlite_master WHERE name='volunteer_email_outbox'").get().sql
    const originalSchema = oldOutbox()
    migrate('0054_volunteer_reminder_offers.sql')
    assert.equal(oldOutbox(), originalSchema)
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM volunteer_scheduled_email_outbox').get().count, 0)
    assert.deepEqual(snapshot(), existing)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally {
    db.close()
  }
})
