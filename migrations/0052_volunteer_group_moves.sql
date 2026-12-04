-- A move closes a source booking and opens a different booking. Assignment and
-- attendance history continue to reference the original occurrence and role.
CREATE TABLE volunteer_group_moves (
  id TEXT PRIMARY KEY NOT NULL,
  organization_id TEXT NOT NULL,
  source_booking_id TEXT NOT NULL,
  leader_account_id TEXT NOT NULL,
  leader_session_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  preferred_date TEXT,
  preferred_role TEXT,
  outcome TEXT NOT NULL DEFAULT 'pending' CHECK(outcome IN ('pending','approved','declined')),
  decided_at INTEGER,
  coordinator_account_id TEXT,
  coordinator_session_id TEXT,
  coordinator_request_id TEXT,
  target_booking_id TEXT UNIQUE,
  target_occurrence_id TEXT,
  target_role_id TEXT,
  target_title TEXT,
  target_role TEXT,
  target_starts_at INTEGER,
  CHECK(preferred_date IS NOT NULL OR preferred_role IS NOT NULL),
  CHECK((outcome='pending' AND decided_at IS NULL AND coordinator_account_id IS NULL AND coordinator_session_id IS NULL AND coordinator_request_id IS NULL)
    OR (outcome!='pending' AND decided_at IS NOT NULL AND coordinator_account_id IS NOT NULL AND coordinator_session_id IS NOT NULL AND coordinator_request_id IS NOT NULL)),
  CHECK((outcome='approved' AND target_booking_id IS NOT NULL AND target_occurrence_id IS NOT NULL AND target_role_id IS NOT NULL
      AND target_title IS NOT NULL AND target_role IS NOT NULL AND target_starts_at IS NOT NULL AND source_booking_id!=target_booking_id)
    OR (outcome!='approved' AND target_booking_id IS NULL AND target_occurrence_id IS NULL AND target_role_id IS NULL
      AND target_title IS NULL AND target_role IS NULL AND target_starts_at IS NULL)),
  UNIQUE(organization_id,source_booking_id,leader_account_id,request_key),
  FOREIGN KEY(organization_id,source_booking_id) REFERENCES volunteer_group_bookings(organization_id,id),
  FOREIGN KEY(organization_id,target_booking_id) REFERENCES volunteer_group_bookings(organization_id,id),
  FOREIGN KEY(organization_id,target_occurrence_id,target_role_id) REFERENCES volunteer_role_requirements(organization_id,occurrence_id,role_id),
  FOREIGN KEY(leader_session_id,leader_account_id) REFERENCES sessions(id,account_id),
  FOREIGN KEY(coordinator_session_id,coordinator_account_id) REFERENCES sessions(id,account_id)
);
CREATE UNIQUE INDEX volunteer_group_one_pending_move ON volunteer_group_moves(organization_id,source_booking_id) WHERE outcome='pending';

CREATE TRIGGER volunteer_group_move_transition BEFORE UPDATE ON volunteer_group_moves
WHEN OLD.outcome!='pending' OR NEW.outcome='pending'
  OR NEW.id!=OLD.id OR NEW.organization_id!=OLD.organization_id OR NEW.source_booking_id!=OLD.source_booking_id
  OR NEW.leader_account_id!=OLD.leader_account_id OR NEW.leader_session_id!=OLD.leader_session_id
  OR NEW.request_key!=OLD.request_key OR NEW.requested_at!=OLD.requested_at
  OR NEW.preferred_date IS NOT OLD.preferred_date OR NEW.preferred_role IS NOT OLD.preferred_role
BEGIN SELECT RAISE(ABORT,'volunteer_group_move_immutable'); END;

CREATE TRIGGER volunteer_group_move_no_delete BEFORE DELETE ON volunteer_group_moves
BEGIN SELECT RAISE(ABORT,'volunteer_group_move_immutable'); END;
