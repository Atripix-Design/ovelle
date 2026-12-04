import { historyTables } from '../src/cloudflare/stage0/domain/organization-recovery-schema.mjs'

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
