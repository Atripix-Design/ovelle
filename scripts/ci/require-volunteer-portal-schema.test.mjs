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
    for (const name of ['0031_volunteer_shift_series.sql', '0032_volunteer_group_bookings.sql', '0033_volunteer_import_batches.sql', '0034_volunteer_documents.sql', '0035_volunteer_group_signup.sql', '0036_volunteer_email_delivery.sql', '0038_group_signup_policy.sql', '0039_volunteer_recognition.sql', '0040_participation_assistant_turns.sql', '0041_volunteer_intake_forms.sql', '0042_volunteer_availability.sql', '0043_restricted_incidents.sql', '0044_volunteer_accommodations.sql', '0045_volunteer_support.sql', '0046_staff_continuity.sql', '0047_staff_continuity_work_types.sql', '0048_volunteer_replacement_links.sql', '0049_volunteer_intake_reviews.sql', '0050_volunteer_group_change_requests.sql', '0051_volunteer_group_capacity_increases.sql', '0052_volunteer_group_moves.sql', '0053_volunteer_calendar_subscriptions.sql']) {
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
