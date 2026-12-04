-- Responsibility is an independent operational record. These rows never grant
-- access or change the owner, reviewer or actor on volunteer records.
CREATE TABLE staff_continuity_events (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  id TEXT NOT NULL,
  occurrence_id TEXT,
  submission_id TEXT,
  source_membership_id TEXT,
  recipient_membership_id TEXT,
  recipient_membership_version INTEGER,
  expires_at INTEGER,
  actor_account_id TEXT NOT NULL REFERENCES accounts(id),
  session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 16 AND 128 AND idempotency_key NOT GLOB '*[^A-Za-z0-9_-]*'),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id,id),
  UNIQUE (organization_id,actor_account_id,idempotency_key),
  CHECK ((occurrence_id IS NULL) != (submission_id IS NULL)),
  CHECK ((recipient_membership_id IS NULL AND recipient_membership_version IS NULL AND expires_at IS NULL) OR
    (recipient_membership_id IS NOT NULL AND recipient_membership_version IS NOT NULL AND recipient_membership_version >= 1
      AND expires_at IS NOT NULL AND expires_at > created_at AND expires_at <= created_at + 2592000000)),
  FOREIGN KEY (organization_id,occurrence_id) REFERENCES volunteer_occurrences(organization_id,id),
  FOREIGN KEY (organization_id,submission_id) REFERENCES volunteer_hours_submissions(organization_id,id),
  FOREIGN KEY (source_membership_id,organization_id) REFERENCES organization_memberships(id,organization_id),
  FOREIGN KEY (recipient_membership_id,organization_id) REFERENCES organization_memberships(id,organization_id),
  FOREIGN KEY (session_id,actor_account_id) REFERENCES sessions(id,account_id)
);
CREATE INDEX staff_continuity_occurrence ON staff_continuity_events(organization_id,occurrence_id);
CREATE INDEX staff_continuity_submission ON staff_continuity_events(organization_id,submission_id);
CREATE TRIGGER staff_continuity_no_update BEFORE UPDATE ON staff_continuity_events
BEGIN SELECT RAISE(ABORT,'staff_continuity_immutable'); END;
CREATE TRIGGER staff_continuity_no_delete BEFORE DELETE ON staff_continuity_events
BEGIN SELECT RAISE(ABORT,'staff_continuity_immutable'); END;

CREATE VIEW staff_continuity_work AS
SELECT 'shift' AS kind, o.id AS work_id, o.organization_id, o.program_id, o.location_id,
  o.title, NULL AS volunteer_name, o.starts_at AS activity_at, o.ends_at AS closes_at, (o.status='published') AS open_status
FROM volunteer_occurrences o
UNION ALL
SELECT 'hours', h.id, h.organization_id, o.program_id, o.location_id,
  o.title, person.display_name, h.start_at, NULL, (h.state='pending')
FROM volunteer_hours_submissions h
JOIN volunteer_assignments a ON a.organization_id=h.organization_id AND a.id=h.assignment_id
JOIN volunteer_occurrences o ON o.organization_id=a.organization_id AND o.id=a.occurrence_id
JOIN volunteer_people person ON person.organization_id=a.organization_id AND person.id=a.person_id;
