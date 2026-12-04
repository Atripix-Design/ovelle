CREATE TABLE volunteer_group_booking_changes (
  id TEXT PRIMARY KEY NOT NULL,
  organization_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  leader_account_id TEXT NOT NULL REFERENCES accounts(id),
  leader_session_id TEXT,
  request_key TEXT,
  requested_at INTEGER NOT NULL,
  requested_places INTEGER NOT NULL CHECK(requested_places>0),
  outcome TEXT NOT NULL DEFAULT 'pending' CHECK(outcome IN ('pending','approved','declined')),
  decided_at INTEGER,
  coordinator_account_id TEXT,
  coordinator_session_id TEXT,
  coordinator_request_id TEXT,
  CHECK((outcome='pending' AND decided_at IS NULL AND coordinator_account_id IS NULL
    AND coordinator_session_id IS NULL AND coordinator_request_id IS NULL)
    OR (outcome!='pending' AND decided_at IS NOT NULL AND coordinator_account_id IS NOT NULL
      AND coordinator_session_id IS NOT NULL AND coordinator_request_id IS NOT NULL)),
  FOREIGN KEY(organization_id,booking_id) REFERENCES volunteer_group_bookings(organization_id,id),
  FOREIGN KEY(leader_session_id,leader_account_id) REFERENCES sessions(id,account_id),
  FOREIGN KEY(coordinator_session_id,coordinator_account_id) REFERENCES sessions(id,account_id)
);
CREATE UNIQUE INDEX volunteer_group_one_pending_change ON volunteer_group_booking_changes(organization_id,booking_id)
  WHERE outcome='pending';
CREATE UNIQUE INDEX volunteer_group_change_request_key ON volunteer_group_booking_changes(organization_id,booking_id,leader_account_id,request_key);
CREATE INDEX volunteer_group_changes_history ON volunteer_group_booking_changes(organization_id,booking_id,leader_account_id,requested_at);

-- Preserve existing receipts, carrying forward only requests that staff could
-- actually act on. The legacy receipt did not record the hold count or session.
INSERT INTO volunteer_group_booking_changes(id,organization_id,booking_id,leader_account_id,requested_at,requested_places)
SELECT lower(hex(randomblob(16))),q.organization_id,q.booking_id,q.account_id,q.requested_at,g.held_places
FROM volunteer_group_release_requests q JOIN volunteer_group_bookings g
  ON g.organization_id=q.organization_id AND g.id=q.booking_id AND g.leader_account_id=q.account_id
JOIN volunteer_occurrences o ON o.organization_id=g.organization_id AND o.id=g.occurrence_id
WHERE g.released_at IS NULL AND g.held_places>0 AND o.status='published';

CREATE TRIGGER volunteer_group_change_transition BEFORE UPDATE ON volunteer_group_booking_changes
WHEN NEW.id!=OLD.id OR NEW.organization_id!=OLD.organization_id OR NEW.booking_id!=OLD.booking_id
  OR NEW.leader_account_id!=OLD.leader_account_id OR NEW.leader_session_id IS NOT OLD.leader_session_id
  OR NEW.request_key IS NOT OLD.request_key OR NEW.requested_at!=OLD.requested_at
  OR NEW.requested_places!=OLD.requested_places OR OLD.outcome!='pending' OR NEW.outcome='pending'
BEGIN SELECT RAISE(ABORT,'volunteer_group_change_immutable'); END;

CREATE TRIGGER volunteer_group_change_no_delete BEFORE DELETE ON volunteer_group_booking_changes
BEGIN SELECT RAISE(ABORT,'volunteer_group_change_immutable'); END;
