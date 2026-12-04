const legacyFormat = 'ovelle-organization-recovery-v1'
export const format = 'ovelle-organization-recovery-v2'
export const maximumRecoveryArchiveBytes = 64 * 1024 * 1024
export const maximumRecoveryRowsPerTable = 100_000
export const recoveryCapturePageRows = 16
// One maximum-size D1 row still fits even with sixfold JSON escaping.
export const recoveryCapturePageBytes = 16 * 1024 * 1024
export const recoveryPdfMinimumBytes = 12
export const recoveryPdfMaximumBytes = 262_144
const table = (name, key, columns, options = {}) => ({
  name, key, columns: [...key, ...columns], where: 'organization_id=$organization', order: key.join(','), ...options,
})

// Explicitly select operational fields. Identity tables, sessions, invitations,
// outboxes, recurring payments and provider credentials never enter the portable file.
const legacyTables = [
  table('programs', ['id'], ['organization_id', 'name', 'version', 'archived_at']),
  table('locations', ['id'], ['organization_id', 'name', 'version', 'archived_at']),
  table('volunteer_people', ['organization_id', 'id'], ['display_name', 'created_at']),
  table('volunteer_people_scopes', ['organization_id', 'person_id', 'program_id', 'location_id'], []),
  table('volunteer_occurrences', ['organization_id', 'id'],
    ['program_id', 'location_id', 'title', 'starts_at', 'ends_at', 'capacity', 'status']),
  table('volunteer_role_requirements', ['organization_id', 'occurrence_id', 'role_id'], ['name', 'capacity']),
  table('volunteer_document_versions', ['id'], ['organization_id', 'person_id', 'program_id', 'location_id', 'document_id',
    'version_number', 'title', 'content', 'content_sha256', 'actor_account_id', 'session_id', 'request_id', 'idempotency_key', 'created_at']),
  table('volunteer_document_acknowledgements', ['version_id', 'actor_account_id'], ['session_id', 'request_id', 'created_at'],
    { where: 'version_id IN (SELECT id FROM volunteer_document_versions WHERE organization_id=$organization)' }),
]

// A historical assignment can be recovered through the normal target constraints.
// Current readiness, grants, and portal assignments do not belong in the archive.
const historicalAssignments = `SELECT assignment_id FROM volunteer_attendance
  WHERE organization_id=$organization
  UNION SELECT assignment_id FROM volunteer_hours_submissions
  WHERE organization_id=$organization
  UNION SELECT assignment_id FROM volunteer_presence_events
  WHERE organization_id=$organization`
const assignmentHistory = `organization_id=$organization AND assignment_id IN (${historicalAssignments})`
export const historyTables = [
  table('volunteer_assignments', ['organization_id', 'id'], ['occurrence_id', 'person_id', 'role_id', 'status', 'created_at'],
    { where: `organization_id=$organization AND id IN (${historicalAssignments})`, targetWhere: 'organization_id=$organization' }),
  table('volunteer_assignment_cancellations', ['organization_id', 'assignment_id'],
    ['actor_account_id', 'session_id', 'request_id', 'reason', 'created_at'],
    { where: assignmentHistory, targetWhere: 'organization_id=$organization' }),
  table('volunteer_attendance', ['organization_id', 'assignment_id'], ['checked_in_at', 'checked_out_at']),
  table('volunteer_presence_events', ['organization_id', 'id'],
    ['assignment_id', 'state', 'reason', 'actor_account_id', 'session_id', 'request_id', 'created_at'], { order: 'rowid' }),
  table('volunteer_hours_submissions', ['organization_id', 'id'],
    ['assignment_id', 'start_at', 'end_at', 'break_minutes', 'state']),
  table('volunteer_hours_decisions', ['organization_id', 'id'],
    ['submission_id', 'reviewer_account_id', 'decision', 'approved_minutes', 'reason', 'created_at'], { order: 'rowid' }),
  table('volunteer_hours_clarification_responses', ['organization_id', 'id'],
    ['submission_id', 'decision_id', 'response', 'source', 'actor_account_id', 'session_id', 'request_id', 'created_at']),
  table('volunteer_correction_requests', ['organization_id', 'id'],
    ['assignment_id', 'reason', 'actor_account_id', 'session_id', 'request_id', 'created_at']),
  table('volunteer_correction_resolutions', ['organization_id', 'id'],
    ['correction_id', 'decision_id', 'checked_in_at', 'checked_out_at', 'reviewer_account_id', 'session_id', 'request_id', 'created_at'],
    { order: 'rowid' }),
  table('volunteer_audit_events', ['organization_id', 'id'],
    ['assignment_id', 'actor_account_id', 'session_id', 'request_id', 'action', 'created_at'],
    { where: assignmentHistory, targetWhere: 'organization_id=$organization' }),
]
const tables = [...legacyTables, ...historyTables]
export const schemas = new Map([[legacyFormat, legacyTables], [format, tables]])
