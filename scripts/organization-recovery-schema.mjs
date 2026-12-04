const legacyFormat = 'ovelle-organization-recovery-v1'
export const format = 'ovelle-organization-recovery-v2'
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
const historyTables = [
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

export function recordFromValues({ columns }, values) {
  return Object.fromEntries(columns.map((column, index) => [column, values[index]]))
}

function historyRecords(records) {
  return Object.fromEntries(historyTables.map(spec => [spec.name, records[spec.name].map(row => recordFromValues(spec, row))]))
}

function byId(rows) {
  return new Map(rows.map(row => [row.id, row]))
}

export function validateArchivedServiceHistory(records) {
  const history = historyRecords(records)
  const assignments = byId(history.volunteer_assignments)
  const submissions = byId(history.volunteer_hours_submissions)
  const decisions = byId(history.volunteer_hours_decisions)
  const corrections = byId(history.volunteer_correction_requests)
  const attendance = new Set(history.volunteer_attendance.map(row => row.assignment_id))
  const responses = new Set(history.volunteer_hours_clarification_responses.map(row => row.decision_id))
  const latest = new Map(history.volunteer_hours_decisions.map(row => [row.submission_id, row]))
  for (const rows of [history.volunteer_assignment_cancellations, history.volunteer_attendance, history.volunteer_presence_events,
    history.volunteer_hours_submissions, history.volunteer_correction_requests, history.volunteer_audit_events]) {
    if (rows.some(row => !assignments.has(row.assignment_id))) throw new Error('Recovery history references an assignment outside the snapshot.')
  }
  if (history.volunteer_assignment_cancellations.some(row => assignments.get(row.assignment_id).status !== 'canceled') ||
      history.volunteer_correction_requests.some(row => !attendance.has(row.assignment_id))) {
    throw new Error('Recovery history does not match its historical assignment or attendance.')
  }
  if (history.volunteer_hours_decisions.some(row => !submissions.has(row.submission_id)) ||
      history.volunteer_hours_clarification_responses.some(row => {
        const decision = decisions.get(row.decision_id)
        return decision?.submission_id !== row.submission_id || decision.decision !== 'clarify'
      }) || history.volunteer_correction_resolutions.some(row => {
        const correction = corrections.get(row.correction_id)
        if (!correction) return true
        if (row.decision_id === null) return false
        const decision = decisions.get(row.decision_id)
        return decision?.decision !== 'adjust' || submissions.get(decision.submission_id)?.assignment_id !== correction.assignment_id
      })) {
    throw new Error('Recovery history has an unresolved decision or correction relationship.')
  }
  const stateByDecision = { approve: 'approved', adjust: 'approved', reject: 'rejected', clarify: 'clarification' }
  if (history.volunteer_hours_submissions.some(row => {
    const last = latest.get(row.id)
    if (!last) return row.state !== 'pending'
    return row.state !== stateByDecision[last.decision] &&
      !(row.state === 'pending' && last.decision === 'clarify' && responses.has(last.id))
  })) {
    throw new Error('Recovery hours state does not match its latest historical decision.')
  }
}

function rowsByParent(rows, parent) {
  const streams = new Map()
  for (const row of rows) {
    const id = parent(row)
    if (!streams.has(id)) streams.set(id, [])
    streams.get(id).push(row.id)
  }
  return streams
}

function requireHistoryPrefix(parents, archived, current, archivedParent, currentParent = archivedParent) {
  const archiveStreams = rowsByParent(archived, archivedParent)
  const targetStreams = rowsByParent(current, currentParent)
  for (const { id } of parents) {
    const target = targetStreams.get(id) ?? []
    const archive = archiveStreams.get(id) ?? []
    if (target.some((entry, index) => entry !== archive[index])) {
      throw new Error('Recovery history is out of order or diverges from the target.')
    }
  }
}

export function validateTargetHistoryOrder(archiveRecords, targetRecords) {
  const archived = historyRecords(archiveRecords)
  const current = historyRecords(targetRecords)
  // These runtime views choose the latest row by insertion order, including
  // decisions with identical timestamps. Append only an exact archive suffix.
  requireHistoryPrefix(archived.volunteer_hours_submissions, archived.volunteer_hours_decisions, current.volunteer_hours_decisions,
    row => row.submission_id)
  requireHistoryPrefix(archived.volunteer_assignments, archived.volunteer_presence_events, current.volunteer_presence_events,
    row => row.assignment_id)
  const archiveCorrections = byId(archived.volunteer_correction_requests)
  const targetCorrections = byId(current.volunteer_correction_requests)
  requireHistoryPrefix(archived.volunteer_assignments, archived.volunteer_correction_resolutions, current.volunteer_correction_resolutions,
    row => archiveCorrections.get(row.correction_id)?.assignment_id, row => targetCorrections.get(row.correction_id)?.assignment_id)
}

export function requireHistoryPrerequisites(database, missing) {
  const session = database.prepare('SELECT 1 FROM sessions WHERE id=? AND account_id=?')
  const account = database.prepare('SELECT 1 FROM accounts WHERE id=?')
  for (const { name } of historyTables) {
    for (const row of missing[name]) {
      const actor = row.actor_account_id ?? row.reviewer_account_id
      if (Object.hasOwn(row, 'session_id') && !session.get(row.session_id, actor)) {
        throw new Error('Recovery history requires the original actor and audit session in the target.')
      }
      if (actor && !account.get(actor)) throw new Error('Recovery history requires the original reviewer in the target.')
    }
  }
  const readiness = database.prepare(`SELECT 1 FROM volunteer_effective_readiness
    WHERE organization_id=? AND occurrence_id=? AND role_id=? AND person_id=? AND state='ready'`)
  for (const row of missing.volunteer_assignments) {
    if (row.status === 'confirmed' && !readiness.get(row.organization_id, row.occurrence_id, row.role_id, row.person_id)) {
      throw new Error('Recovery of a confirmed assignment requires matching effective readiness in the target.')
    }
  }
}

export function requireNoHistoryDelivery(database, name, rows) {
  if (name === 'volunteer_hours_decisions') {
    const recipient = database.prepare(`SELECT 1 FROM volunteer_hours_submissions h
      JOIN volunteer_portal_invitations i ON i.organization_id=h.organization_id AND i.assignment_id=h.assignment_id
      JOIN volunteer_email_recipients p ON p.account_id=i.account_id WHERE h.organization_id=? AND h.id=? LIMIT 1`)
    if (rows.some(row => recipient.get(row.organization_id, row.submission_id))) {
      throw new Error('Recovery would enqueue volunteer hours email in the target.')
    }
  }
  if (name === 'volunteer_assignment_cancellations') {
    const notice = database.prepare('SELECT 1 FROM volunteer_placement_notices WHERE organization_id=? AND assignment_id=? LIMIT 1')
    if (rows.some(row => notice.get(row.organization_id, row.assignment_id))) {
      throw new Error('Recovery would append a volunteer placement notice in the target.')
    }
  }
}
