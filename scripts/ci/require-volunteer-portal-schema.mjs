import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hostedWorkerOrigin } from './hosted-worker-target.mjs'

const table = 'volunteer_portal_invitations'
const migrations = [
  '0028_volunteer_portal.sql', '0029_volunteer_recruitment.sql', '0030_volunteer_placement_notices.sql',
  '0031_volunteer_shift_series.sql', '0032_volunteer_group_bookings.sql', '0033_volunteer_import_batches.sql',
  '0034_volunteer_documents.sql',
  '0035_volunteer_group_signup.sql',
  '0036_volunteer_email_delivery.sql',
  '0038_group_signup_policy.sql',
  '0039_volunteer_recognition.sql',
  '0040_participation_assistant_turns.sql',
  '0041_volunteer_intake_forms.sql',
  '0042_volunteer_availability.sql',
  '0043_restricted_incidents.sql',
  '0044_volunteer_accommodations.sql',
  '0045_volunteer_support.sql',
  '0048_volunteer_replacement_links.sql',
  '0049_volunteer_intake_reviews.sql',
  '0050_volunteer_group_change_requests.sql',
  '0051_volunteer_group_capacity_increases.sql',
  '0052_volunteer_group_moves.sql',
  '0053_volunteer_calendar_subscriptions.sql',
  '0054_volunteer_reminder_offers.sql',
]
const recruitmentTables = ['volunteer_recruitment_listings', 'volunteer_recruitment_applications']
const noticeTable = 'volunteer_placement_notices'
const noticeTriggers = ['volunteer_placement_confirmed', 'volunteer_placement_canceled', 'volunteer_placement_notice_no_update', 'volunteer_placement_notice_no_delete']
const tables = [
  'volunteer_group_moves', 'volunteer_calendar_subscriptions',
  table, ...recruitmentTables, noticeTable,
  'volunteer_shift_series', 'volunteer_shift_series_members', 'volunteer_shift_series_receipts',
  'volunteer_group_bookings', 'volunteer_group_assignments', 'volunteer_group_booking_events',
  'volunteer_import_batches',
  'volunteer_document_versions', 'volunteer_document_acknowledgements',
  'volunteer_group_signup_links', 'volunteer_group_signup_requests', 'volunteer_group_release_requests',
  'volunteer_email_preferences', 'volunteer_email_outbox', 'volunteer_scheduled_email_outbox',
  'organization_group_signup_policies', 'organization_group_signup_policy_events',
  'volunteer_recognition_preferences', 'volunteer_recognition_outbox',
  'participation_assistant_turns',
  'volunteer_intake_forms', 'volunteer_intake_responses', 'volunteer_intake_review_events',
  'volunteer_availability',
  'volunteer_replacement_links',
  'volunteer_group_booking_changes',
  'volunteer_support_requests', 'volunteer_support_updates',
  'incident_reviewer_events', 'incident_reports', 'incident_reviews',
  'accommodation_reviewer_events', 'accommodation_requests', 'accommodation_responses',
]
const triggers = [
  'volunteer_group_move_transition', 'volunteer_group_move_no_delete',
  'volunteer_group_capacity_increase',
  'volunteer_group_change_transition', 'volunteer_group_change_no_delete',
  'volunteer_replacement_link_matches_offer', 'volunteer_replacement_link_no_update', 'volunteer_replacement_link_no_delete',
  'volunteer_support_request_no_update', 'volunteer_support_request_no_delete',
  'volunteer_support_update_no_update', 'volunteer_support_update_no_delete',
  ...noticeTriggers, 'volunteer_shift_series_receipt_no_update', 'volunteer_shift_series_receipt_no_delete',
  'volunteer_group_booking_capacity', 'volunteer_group_hold_assignment', 'volunteer_group_hold_offer',
  'volunteer_group_hold_occurrence', 'volunteer_group_hold_role', 'volunteer_group_assignment_matches_booking',
  'volunteer_group_restore_canceled_place', 'volunteer_import_batch_no_update', 'volunteer_import_batch_no_delete',
  'volunteer_document_version_no_update', 'volunteer_document_version_no_delete',
  'volunteer_document_acknowledgement_no_update', 'volunteer_document_acknowledgement_no_delete',
  'volunteer_email_queue_placement', 'volunteer_email_queue_review',
  'incident_reviewer_events_no_update', 'incident_reviewer_events_no_delete',
  'incident_reports_no_update', 'incident_reports_no_delete', 'incident_reviews_no_update', 'incident_reviews_no_delete',
  'accommodation_reviewer_events_no_update', 'accommodation_reviewer_events_no_delete',
  'accommodation_requests_no_update', 'accommodation_requests_no_delete', 'accommodation_responses_no_update', 'accommodation_responses_no_delete',
  'volunteer_group_signup_cutoff_no_update', 'organization_group_signup_policy_events_no_update', 'organization_group_signup_policy_events_no_delete',
  'volunteer_recognition_preserve_receipt', 'volunteer_recognition_keep_receipt',
  'volunteer_intake_form_no_update', 'volunteer_intake_form_no_delete',
  'volunteer_intake_response_no_update', 'volunteer_intake_response_no_delete',
  'volunteer_intake_review_tenant', 'volunteer_intake_review_no_update', 'volunteer_intake_review_no_delete',
]
const groupBookingIndexes = ['volunteer_group_one_pending_move', 'volunteer_group_one_pending_change', 'volunteer_group_change_request_key', 'volunteer_group_signup_booking', 'volunteer_group_signup_pending']
const views = ['volunteer_recruitment_review_state', 'volunteer_group_holds', 'volunteer_email_recipients',
  'volunteer_recognition_accounts', 'volunteer_recognition_recipients', 'volunteer_recognition_approved', 'volunteer_availability_links', 'incident_current_reviewers', 'incident_eligible_reviewers', 'accommodation_current_reviewers']
const indexes = ['volunteer_portal_assignment', 'volunteer_portal_one_pending', 'volunteer_portal_account', 'volunteer_portal_account_placement']
const emailIndexes = ['volunteer_email_outbox_ready', 'volunteer_email_outbox_stale', 'volunteer_email_outbox_recipient']
const eventIndex = 'volunteer_email_outbox_event'
const scheduledIndexes = ['volunteer_scheduled_email_ready', 'volunteer_scheduled_email_stale', 'volunteer_scheduled_email_recipient']
const offerIndex = 'volunteer_scheduled_email_offer'
const reminderEventIndex = 'volunteer_scheduled_email_reminder'
const reminderIndex = 'volunteer_email_reminder_occurrences'
const recognitionIndexes = ['volunteer_recognition_milestone', 'volunteer_recognition_contact_milestone']
const columns = ['token_digest', 'contact_proof', 'issuer_membership_id', 'issuer_membership_version', 'account_id', 'assignment_id']
const documentRequirements = ['volunteer_document_versions_scope', 'document-content', 'document-review-primary-key']
const required = [
  ...documentRequirements, ...migrations, ...tables, ...indexes, ...groupBookingIndexes, ...columns, ...triggers, ...views, ...emailIndexes, eventIndex, ...scheduledIndexes, offerIndex, reminderEventIndex, reminderIndex, 'volunteer-email-offer-reference', ...recognitionIndexes,
  'application-primary-key', 'volunteer_recruitment_account', 'notice-primary-key', 'group-signup-cutoff', 'group-capacity-adjustment',
  'participation_assistant_turns_month', 'assistant-turn-primary-key',
  'intake-form-primary-key', 'intake-response-primary-key',
  'availability-primary-key',
]
const quoted = names => names.map(name => `'${name}'`).join(',')

// A single JSON value avoids the D1 limit on arguments to json_array().
const requiredJson = JSON.stringify(required).replaceAll("'", "''")
export const query = `SELECT required.value AS name FROM json_each('${requiredJson}') AS required
WHERE CASE
  WHEN required.value IN (${quoted(migrations)}) THEN EXISTS
    (SELECT 1 FROM d1_migrations WHERE name=required.value)
  WHEN required.value IN (${quoted(tables)}) THEN EXISTS
    (SELECT 1 FROM sqlite_master WHERE type='table' AND name=required.value)
  WHEN required.value IN (${quoted(triggers)}) THEN EXISTS
    (SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=required.value)
  WHEN required.value IN (${quoted(views)}) THEN EXISTS
    (SELECT 1 FROM sqlite_master WHERE type='view' AND name=required.value)
  WHEN required.value IN (${quoted(emailIndexes)}) THEN EXISTS
    (SELECT 1 FROM pragma_index_list('volunteer_email_outbox') WHERE name=required.value)
  WHEN required.value='${eventIndex}' THEN
    EXISTS (SELECT 1 FROM pragma_index_list('volunteer_email_outbox') WHERE name='${eventIndex}' AND "unique"=1 AND partial=0)
    AND (SELECT group_concat(name,',') FROM (SELECT name FROM pragma_index_info('${eventIndex}') ORDER BY seqno))
      ='organization_id,assignment_id,kind,event_key'
  WHEN required.value IN (${quoted(scheduledIndexes)}) THEN EXISTS
    (SELECT 1 FROM pragma_index_list('volunteer_scheduled_email_outbox') WHERE name=required.value)
  WHEN required.value IN ('${offerIndex}','${reminderEventIndex}') THEN
    EXISTS (SELECT 1 FROM pragma_index_list('volunteer_scheduled_email_outbox') WHERE name=required.value AND "unique"=1 AND partial=1)
    AND (SELECT group_concat(name,',') FROM (SELECT name FROM pragma_index_info(required.value) ORDER BY seqno))
      =CASE required.value WHEN '${offerIndex}' THEN 'organization_id,event_key,recipient_account_id'
        ELSE 'organization_id,assignment_id,kind,event_key' END
  WHEN required.value='${reminderIndex}' THEN
    EXISTS (SELECT 1 FROM pragma_index_list('volunteer_occurrences') WHERE name='${reminderIndex}' AND partial=1)
    AND (SELECT group_concat(name,',') FROM (SELECT name FROM pragma_index_info('${reminderIndex}') ORDER BY seqno))
      ='starts_at,organization_id,id'
  WHEN required.value='volunteer-email-offer-reference' THEN
    EXISTS (SELECT 1 FROM pragma_foreign_key_list('volunteer_scheduled_email_outbox')
      WHERE "table"='${table}' AND "from"='invitation_id' AND "to"='id')
    AND EXISTS (SELECT 1 FROM pragma_table_info('volunteer_scheduled_email_outbox') WHERE name='offer_reference' AND type='TEXT')
  WHEN required.value IN (${quoted(recognitionIndexes)}) THEN
    EXISTS (SELECT 1 FROM pragma_index_list('volunteer_recognition_outbox') WHERE name=required.value AND "unique"=1 AND partial=0)
    AND (SELECT group_concat(name,',') FROM (SELECT name FROM pragma_index_info(required.value) ORDER BY seqno))
      =CASE required.value WHEN 'volunteer_recognition_milestone' THEN 'organization_id,person_id,milestone_hours'
        ELSE 'organization_id,recipient_account_id,milestone_hours' END
  WHEN required.value IN (${quoted(indexes)}) THEN EXISTS
    (SELECT 1 FROM pragma_index_list('${table}') WHERE name=required.value AND partial=1
      AND "unique"=(required.value <> 'volunteer_portal_account'))
  WHEN required.value IN (${quoted(groupBookingIndexes)}) THEN EXISTS
    (SELECT 1 FROM sqlite_master WHERE type='index' AND name=required.value)
  WHEN required.value IN (${quoted(columns)}) THEN EXISTS
    (SELECT 1 FROM pragma_table_info('${table}') WHERE name=required.value)
  WHEN required.value='group-signup-cutoff' THEN EXISTS
    (SELECT 1 FROM pragma_table_info('volunteer_group_signup_links') WHERE name='cutoff_minutes' AND "notnull"=1 AND dflt_value='0')
  WHEN required.value='group-capacity-adjustment' THEN
    EXISTS (SELECT 1 FROM pragma_table_info('volunteer_group_booking_changes') WHERE name='kind' AND "notnull"=1 AND dflt_value=quote('release'))
    AND EXISTS (SELECT 1 FROM pragma_table_info('volunteer_group_booking_changes') WHERE name='expected_reserved_places')
    AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('volunteer_group_bookings') WHERE "from"='capacity_change_id'
      AND "table"='volunteer_group_booking_changes' AND "to"='id')
  WHEN required.value='volunteer_recruitment_account' THEN EXISTS
    (SELECT 1 FROM pragma_index_list('volunteer_recruitment_applications') WHERE name=required.value)
  WHEN required.value='application-primary-key' THEN
    EXISTS (SELECT 1 FROM pragma_table_info('volunteer_recruitment_applications') WHERE name='listing_id' AND pk=1)
    AND EXISTS (SELECT 1 FROM pragma_table_info('volunteer_recruitment_applications') WHERE name='account_id' AND pk=2)
  WHEN required.value='intake-form-primary-key' THEN
    EXISTS (SELECT 1 FROM pragma_table_info('volunteer_intake_forms') WHERE name='listing_id' AND pk=1)
    AND EXISTS (SELECT 1 FROM pragma_table_info('volunteer_intake_forms') WHERE name='version' AND pk=2)
  WHEN required.value='intake-response-primary-key' THEN
    EXISTS (SELECT 1 FROM pragma_table_info('volunteer_intake_responses') WHERE name='listing_id' AND pk=1)
    AND EXISTS (SELECT 1 FROM pragma_table_info('volunteer_intake_responses') WHERE name='account_id' AND pk=2)
  WHEN required.value='notice-primary-key' THEN
    EXISTS (SELECT 1 FROM pragma_table_info('${noticeTable}') WHERE name='organization_id' AND pk=1)
    AND EXISTS (SELECT 1 FROM pragma_table_info('${noticeTable}') WHERE name='assignment_id' AND pk=2)
    AND EXISTS (SELECT 1 FROM pragma_table_info('${noticeTable}') WHERE name='sequence' AND pk=3)
  WHEN required.value='volunteer_document_versions_scope' THEN EXISTS
    (SELECT 1 FROM pragma_index_list('volunteer_document_versions') WHERE name=required.value)
  WHEN required.value='document-content' THEN EXISTS
    (SELECT 1 FROM pragma_table_info('volunteer_document_versions') WHERE name='content' AND type='BLOB' AND "notnull"=1)
  WHEN required.value='document-review-primary-key' THEN
    EXISTS (SELECT 1 FROM pragma_table_info('volunteer_document_acknowledgements') WHERE name='version_id' AND pk=1)
    AND EXISTS (SELECT 1 FROM pragma_table_info('volunteer_document_acknowledgements') WHERE name='actor_account_id' AND pk=2)
  WHEN required.value='participation_assistant_turns_month' THEN
    EXISTS (SELECT 1 FROM pragma_index_list('participation_assistant_turns') WHERE name=required.value AND partial=0)
    AND (SELECT group_concat(name,',') FROM (
      SELECT name FROM pragma_index_info('participation_assistant_turns_month') ORDER BY seqno
    )) = 'organization_id,month_utc'
  WHEN required.value='assistant-turn-primary-key' THEN
    (SELECT group_concat(name,',') FROM (
      SELECT name FROM pragma_table_info('participation_assistant_turns') WHERE pk>0 ORDER BY pk
    )) = 'organization_id,account_id,request_key'
  WHEN required.value='availability-primary-key' THEN
    EXISTS (SELECT 1 FROM pragma_table_info('volunteer_availability') WHERE name='organization_id' AND pk=1)
    AND EXISTS (SELECT 1 FROM pragma_table_info('volunteer_availability') WHERE name='account_id' AND pk=2)
    AND EXISTS (SELECT 1 FROM pragma_table_info('volunteer_availability') WHERE name='revision' AND type='INTEGER' AND "notnull"=1)
  ELSE 0 END`

export function assertVolunteerPortalSchema(result) {
  if (!Array.isArray(result) || result.length !== 1 || result[0]?.success !== true || !Array.isArray(result[0].results)) {
    throw new Error('Cannot verify target volunteer portal schema')
  }
  const present = new Set(result[0].results.map(row => row?.name))
  if (required.some(name => !present.has(name))) {
    throw new Error('Target volunteer workflow schema is incomplete; apply the reviewed volunteer workflow migrations before hosted delivery')
  }
}

export function requireVolunteerPortalSchema(environment) {
  const config = JSON.parse(readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'))
  if (!hostedWorkerOrigin(environment, config)) {
    console.log('Production public Worker has no hosted volunteer portal')
    return
  }
  const output = execFileSync(resolve(import.meta.dirname, '../../node_modules/.bin/wrangler'), [
    'd1', 'execute', 'DB', '--env', environment, '--remote', '--command', query, '--json',
  ], { encoding: 'utf8', maxBuffer: 1024 * 1024 })
  assertVolunteerPortalSchema(JSON.parse(output))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  requireVolunteerPortalSchema(process.argv[2] ?? process.env.APP_ENV)
}
