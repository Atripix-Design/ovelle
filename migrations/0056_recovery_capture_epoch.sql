-- A capture may span several primary D1 reads. The pinned organization epoch
-- is valid only while every projected archive row and owner predicate stays stable.
CREATE TABLE organization_recovery_epochs (
  organization_id TEXT PRIMARY KEY NOT NULL REFERENCES organizations(id),
  epoch INTEGER NOT NULL DEFAULT 0 CHECK(epoch BETWEEN 0 AND 9007199254740991)
) STRICT;

INSERT INTO organization_recovery_epochs(organization_id) SELECT id FROM organizations;

CREATE TRIGGER recovery_epoch_new_organization AFTER INSERT ON organizations
BEGIN
  INSERT INTO organization_recovery_epochs(organization_id) VALUES(NEW.id);
END;

CREATE TRIGGER recovery_epoch_no_replace BEFORE INSERT ON organization_recovery_epochs
WHEN NEW.epoch!=0 OR EXISTS(SELECT 1 FROM organization_recovery_epochs WHERE organization_id=NEW.organization_id)
BEGIN SELECT RAISE(ABORT,'recovery_epoch_immutable'); END;

CREATE TRIGGER recovery_epoch_monotonic BEFORE UPDATE ON organization_recovery_epochs
WHEN NEW.organization_id!=OLD.organization_id OR NEW.epoch!=OLD.epoch+1
BEGIN SELECT RAISE(ABORT,'recovery_epoch_immutable'); END;

CREATE TRIGGER recovery_epoch_no_delete BEFORE DELETE ON organization_recovery_epochs
BEGIN SELECT RAISE(ABORT,'recovery_epoch_immutable'); END;

CREATE TRIGGER recovery_epoch_organization_owner AFTER UPDATE ON organizations
WHEN OLD.owner_account_id IS NOT NEW.owner_account_id
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.id;
END;

CREATE TRIGGER recovery_epoch_owner_availability AFTER UPDATE ON accounts
WHEN (OLD.disabled_at IS NULL) IS NOT (NEW.disabled_at IS NULL)
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1
  WHERE organization_id IN (SELECT id FROM organizations WHERE owner_account_id=NEW.id);
END;

CREATE TRIGGER recovery_epoch_owner_membership_insert AFTER INSERT ON organization_memberships
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (SELECT id FROM organizations WHERE (id=NEW.organization_id AND owner_account_id=NEW.account_id AND NEW.state='active' AND NEW.preset='admin'));
END;

CREATE TRIGGER recovery_epoch_owner_membership_update AFTER UPDATE ON organization_memberships
WHEN OLD.organization_id IS NOT NEW.organization_id OR OLD.account_id IS NOT NEW.account_id OR OLD.state IS NOT NEW.state OR OLD.preset IS NOT NEW.preset
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (SELECT id FROM organizations WHERE (id=OLD.organization_id AND owner_account_id=OLD.account_id AND OLD.state='active' AND OLD.preset='admin') OR (id=NEW.organization_id AND owner_account_id=NEW.account_id AND NEW.state='active' AND NEW.preset='admin'));
END;

CREATE TRIGGER recovery_epoch_owner_membership_delete AFTER DELETE ON organization_memberships
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (SELECT id FROM organizations WHERE (id=OLD.organization_id AND owner_account_id=OLD.account_id AND OLD.state='active' AND OLD.preset='admin'));
END;

-- These triggers track the columns selected by the portable V2 recovery schema.
-- Presence, decisions and resolutions also use rowid as historical order.
CREATE TRIGGER recovery_epoch_programs_insert AFTER INSERT ON programs
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_programs_update AFTER UPDATE ON programs
WHEN OLD.id IS NOT NEW.id
  OR OLD.organization_id IS NOT NEW.organization_id
  OR OLD.name IS NOT NEW.name
  OR OLD.version IS NOT NEW.version
  OR OLD.archived_at IS NOT NEW.archived_at
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_programs_delete AFTER DELETE ON programs
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_locations_insert AFTER INSERT ON locations
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_locations_update AFTER UPDATE ON locations
WHEN OLD.id IS NOT NEW.id
  OR OLD.organization_id IS NOT NEW.organization_id
  OR OLD.name IS NOT NEW.name
  OR OLD.version IS NOT NEW.version
  OR OLD.archived_at IS NOT NEW.archived_at
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_locations_delete AFTER DELETE ON locations
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_people_insert AFTER INSERT ON volunteer_people
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_people_update AFTER UPDATE ON volunteer_people
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.id IS NOT NEW.id
  OR OLD.display_name IS NOT NEW.display_name
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_people_delete AFTER DELETE ON volunteer_people
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_people_scopes_insert AFTER INSERT ON volunteer_people_scopes
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_people_scopes_update AFTER UPDATE ON volunteer_people_scopes
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.person_id IS NOT NEW.person_id
  OR OLD.program_id IS NOT NEW.program_id
  OR OLD.location_id IS NOT NEW.location_id
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_people_scopes_delete AFTER DELETE ON volunteer_people_scopes
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_occurrences_insert AFTER INSERT ON volunteer_occurrences
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_occurrences_update AFTER UPDATE ON volunteer_occurrences
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.id IS NOT NEW.id
  OR OLD.program_id IS NOT NEW.program_id
  OR OLD.location_id IS NOT NEW.location_id
  OR OLD.title IS NOT NEW.title
  OR OLD.starts_at IS NOT NEW.starts_at
  OR OLD.ends_at IS NOT NEW.ends_at
  OR OLD.capacity IS NOT NEW.capacity
  OR OLD.status IS NOT NEW.status
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_occurrences_delete AFTER DELETE ON volunteer_occurrences
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_role_requirements_insert AFTER INSERT ON volunteer_role_requirements
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_role_requirements_update AFTER UPDATE ON volunteer_role_requirements
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.occurrence_id IS NOT NEW.occurrence_id
  OR OLD.role_id IS NOT NEW.role_id
  OR OLD.name IS NOT NEW.name
  OR OLD.capacity IS NOT NEW.capacity
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_role_requirements_delete AFTER DELETE ON volunteer_role_requirements
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_document_versions_insert AFTER INSERT ON volunteer_document_versions
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_document_versions_update AFTER UPDATE ON volunteer_document_versions
WHEN OLD.id IS NOT NEW.id
  OR OLD.organization_id IS NOT NEW.organization_id
  OR OLD.person_id IS NOT NEW.person_id
  OR OLD.program_id IS NOT NEW.program_id
  OR OLD.location_id IS NOT NEW.location_id
  OR OLD.document_id IS NOT NEW.document_id
  OR OLD.version_number IS NOT NEW.version_number
  OR OLD.title IS NOT NEW.title
  OR OLD.content IS NOT NEW.content
  OR OLD.content_sha256 IS NOT NEW.content_sha256
  OR OLD.actor_account_id IS NOT NEW.actor_account_id
  OR OLD.session_id IS NOT NEW.session_id
  OR OLD.request_id IS NOT NEW.request_id
  OR OLD.idempotency_key IS NOT NEW.idempotency_key
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_document_versions_delete AFTER DELETE ON volunteer_document_versions
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_document_acknowledgements_insert AFTER INSERT ON volunteer_document_acknowledgements
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=(SELECT organization_id FROM volunteer_document_versions WHERE id=NEW.version_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_document_acknowledgements_update AFTER UPDATE ON volunteer_document_acknowledgements
WHEN OLD.version_id IS NOT NEW.version_id
  OR OLD.actor_account_id IS NOT NEW.actor_account_id
  OR OLD.session_id IS NOT NEW.session_id
  OR OLD.request_id IS NOT NEW.request_id
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (SELECT organization_id FROM volunteer_document_versions WHERE id IN (OLD.version_id,NEW.version_id));
END;

CREATE TRIGGER recovery_epoch_volunteer_document_acknowledgements_delete AFTER DELETE ON volunteer_document_acknowledgements
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=(SELECT organization_id FROM volunteer_document_versions WHERE id=OLD.version_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_assignments_insert AFTER INSERT ON volunteer_assignments
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_assignments_update AFTER UPDATE ON volunteer_assignments
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.id IS NOT NEW.id
  OR OLD.occurrence_id IS NOT NEW.occurrence_id
  OR OLD.person_id IS NOT NEW.person_id
  OR OLD.role_id IS NOT NEW.role_id
  OR OLD.status IS NOT NEW.status
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_assignments_delete AFTER DELETE ON volunteer_assignments
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_assignment_cancellations_insert AFTER INSERT ON volunteer_assignment_cancellations
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_assignment_cancellations_update AFTER UPDATE ON volunteer_assignment_cancellations
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.assignment_id IS NOT NEW.assignment_id
  OR OLD.actor_account_id IS NOT NEW.actor_account_id
  OR OLD.session_id IS NOT NEW.session_id
  OR OLD.request_id IS NOT NEW.request_id
  OR OLD.reason IS NOT NEW.reason
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_assignment_cancellations_delete AFTER DELETE ON volunteer_assignment_cancellations
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_attendance_insert AFTER INSERT ON volunteer_attendance
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_attendance_update AFTER UPDATE ON volunteer_attendance
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.assignment_id IS NOT NEW.assignment_id
  OR OLD.checked_in_at IS NOT NEW.checked_in_at
  OR OLD.checked_out_at IS NOT NEW.checked_out_at
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_attendance_delete AFTER DELETE ON volunteer_attendance
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_presence_events_insert AFTER INSERT ON volunteer_presence_events
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_presence_events_update AFTER UPDATE ON volunteer_presence_events
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.id IS NOT NEW.id
  OR OLD.assignment_id IS NOT NEW.assignment_id
  OR OLD.state IS NOT NEW.state
  OR OLD.reason IS NOT NEW.reason
  OR OLD.actor_account_id IS NOT NEW.actor_account_id
  OR OLD.session_id IS NOT NEW.session_id
  OR OLD.request_id IS NOT NEW.request_id
  OR OLD.created_at IS NOT NEW.created_at
  OR OLD.rowid IS NOT NEW.rowid
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_presence_events_delete AFTER DELETE ON volunteer_presence_events
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_hours_submissions_insert AFTER INSERT ON volunteer_hours_submissions
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_hours_submissions_update AFTER UPDATE ON volunteer_hours_submissions
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.id IS NOT NEW.id
  OR OLD.assignment_id IS NOT NEW.assignment_id
  OR OLD.start_at IS NOT NEW.start_at
  OR OLD.end_at IS NOT NEW.end_at
  OR OLD.break_minutes IS NOT NEW.break_minutes
  OR OLD.state IS NOT NEW.state
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_hours_submissions_delete AFTER DELETE ON volunteer_hours_submissions
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_hours_decisions_insert AFTER INSERT ON volunteer_hours_decisions
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_hours_decisions_update AFTER UPDATE ON volunteer_hours_decisions
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.id IS NOT NEW.id
  OR OLD.submission_id IS NOT NEW.submission_id
  OR OLD.reviewer_account_id IS NOT NEW.reviewer_account_id
  OR OLD.decision IS NOT NEW.decision
  OR OLD.approved_minutes IS NOT NEW.approved_minutes
  OR OLD.reason IS NOT NEW.reason
  OR OLD.created_at IS NOT NEW.created_at
  OR OLD.rowid IS NOT NEW.rowid
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_hours_decisions_delete AFTER DELETE ON volunteer_hours_decisions
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_hours_clarification_responses_insert AFTER INSERT ON volunteer_hours_clarification_responses
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_hours_clarification_responses_update AFTER UPDATE ON volunteer_hours_clarification_responses
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.id IS NOT NEW.id
  OR OLD.submission_id IS NOT NEW.submission_id
  OR OLD.decision_id IS NOT NEW.decision_id
  OR OLD.response IS NOT NEW.response
  OR OLD.source IS NOT NEW.source
  OR OLD.actor_account_id IS NOT NEW.actor_account_id
  OR OLD.session_id IS NOT NEW.session_id
  OR OLD.request_id IS NOT NEW.request_id
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_hours_clarification_responses_delete AFTER DELETE ON volunteer_hours_clarification_responses
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_correction_requests_insert AFTER INSERT ON volunteer_correction_requests
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_correction_requests_update AFTER UPDATE ON volunteer_correction_requests
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.id IS NOT NEW.id
  OR OLD.assignment_id IS NOT NEW.assignment_id
  OR OLD.reason IS NOT NEW.reason
  OR OLD.actor_account_id IS NOT NEW.actor_account_id
  OR OLD.session_id IS NOT NEW.session_id
  OR OLD.request_id IS NOT NEW.request_id
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_correction_requests_delete AFTER DELETE ON volunteer_correction_requests
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_correction_resolutions_insert AFTER INSERT ON volunteer_correction_resolutions
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_correction_resolutions_update AFTER UPDATE ON volunteer_correction_resolutions
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.id IS NOT NEW.id
  OR OLD.correction_id IS NOT NEW.correction_id
  OR OLD.decision_id IS NOT NEW.decision_id
  OR OLD.checked_in_at IS NOT NEW.checked_in_at
  OR OLD.checked_out_at IS NOT NEW.checked_out_at
  OR OLD.reviewer_account_id IS NOT NEW.reviewer_account_id
  OR OLD.session_id IS NOT NEW.session_id
  OR OLD.request_id IS NOT NEW.request_id
  OR OLD.created_at IS NOT NEW.created_at
  OR OLD.rowid IS NOT NEW.rowid
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_correction_resolutions_delete AFTER DELETE ON volunteer_correction_resolutions
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_audit_events_insert AFTER INSERT ON volunteer_audit_events
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=NEW.organization_id;
END;

CREATE TRIGGER recovery_epoch_volunteer_audit_events_update AFTER UPDATE ON volunteer_audit_events
WHEN OLD.organization_id IS NOT NEW.organization_id
  OR OLD.id IS NOT NEW.id
  OR OLD.assignment_id IS NOT NEW.assignment_id
  OR OLD.actor_account_id IS NOT NEW.actor_account_id
  OR OLD.session_id IS NOT NEW.session_id
  OR OLD.request_id IS NOT NEW.request_id
  OR OLD.action IS NOT NEW.action
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id IN (OLD.organization_id,NEW.organization_id);
END;

CREATE TRIGGER recovery_epoch_volunteer_audit_events_delete AFTER DELETE ON volunteer_audit_events
BEGIN
  UPDATE organization_recovery_epochs SET epoch=epoch+1 WHERE organization_id=OLD.organization_id;
END;
