-- Expand coverage while preserving event order, receipts and original foreign keys.
DROP VIEW staff_continuity_work;
CREATE TABLE staff_continuity_events_next (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  id TEXT NOT NULL,
  occurrence_id TEXT,
  submission_id TEXT,
  readiness_open_event_id TEXT,
  correction_id TEXT,
  group_booking_id TEXT,
  work_kind TEXT GENERATED ALWAYS AS (CASE
    WHEN occurrence_id IS NOT NULL THEN 'shift'
    WHEN submission_id IS NOT NULL THEN 'hours'
    WHEN readiness_open_event_id IS NOT NULL THEN 'onboarding'
    WHEN correction_id IS NOT NULL THEN 'correction'
    ELSE 'group-contact' END) VIRTUAL,
  work_id TEXT GENERATED ALWAYS AS (coalesce(occurrence_id,submission_id,readiness_open_event_id,correction_id,group_booking_id)) VIRTUAL,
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
  CHECK ((occurrence_id IS NOT NULL) + (submission_id IS NOT NULL) + (readiness_open_event_id IS NOT NULL)
    + (correction_id IS NOT NULL) + (group_booking_id IS NOT NULL) = 1),
  CHECK ((recipient_membership_id IS NULL AND recipient_membership_version IS NULL AND expires_at IS NULL) OR
    (recipient_membership_id IS NOT NULL AND recipient_membership_version IS NOT NULL AND recipient_membership_version >= 1
      AND expires_at IS NOT NULL AND expires_at > created_at AND expires_at <= created_at + 2592000000)),
  FOREIGN KEY (organization_id,occurrence_id) REFERENCES volunteer_occurrences(organization_id,id),
  FOREIGN KEY (organization_id,submission_id) REFERENCES volunteer_hours_submissions(organization_id,id),
  FOREIGN KEY (organization_id,readiness_open_event_id) REFERENCES volunteer_readiness_open_events(organization_id,id),
  FOREIGN KEY (organization_id,correction_id) REFERENCES volunteer_correction_requests(organization_id,id),
  FOREIGN KEY (organization_id,group_booking_id) REFERENCES volunteer_group_bookings(organization_id,id),
  FOREIGN KEY (source_membership_id,organization_id) REFERENCES organization_memberships(id,organization_id),
  FOREIGN KEY (recipient_membership_id,organization_id) REFERENCES organization_memberships(id,organization_id),
  FOREIGN KEY (session_id,actor_account_id) REFERENCES sessions(id,account_id)
);
INSERT INTO staff_continuity_events_next(organization_id,id,occurrence_id,submission_id,source_membership_id,recipient_membership_id,
  recipient_membership_version,expires_at,actor_account_id,session_id,request_id,idempotency_key,request_digest,created_at)
SELECT organization_id,id,occurrence_id,submission_id,source_membership_id,recipient_membership_id,
  recipient_membership_version,expires_at,actor_account_id,session_id,request_id,idempotency_key,request_digest,created_at FROM staff_continuity_events ORDER BY rowid;
DROP TABLE staff_continuity_events;
ALTER TABLE staff_continuity_events_next RENAME TO staff_continuity_events;
CREATE INDEX staff_continuity_work_history ON staff_continuity_events(organization_id,work_kind,work_id);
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
JOIN volunteer_people person ON person.organization_id=a.organization_id AND person.id=a.person_id
UNION ALL
SELECT 'onboarding', opened.id, opened.organization_id, o.program_id, o.location_id,
  o.title || ' · ' || role.name, person.display_name, opened.created_at, o.ends_at,
  (o.status='published' AND readiness.state='pending')
FROM volunteer_readiness_open_events opened
JOIN volunteer_effective_readiness readiness ON readiness.organization_id=opened.organization_id
  AND readiness.occurrence_id=opened.occurrence_id AND readiness.role_id=opened.role_id AND readiness.person_id=opened.person_id
JOIN volunteer_occurrences o ON o.organization_id=opened.organization_id AND o.id=opened.occurrence_id
JOIN volunteer_role_requirements role ON role.organization_id=opened.organization_id
  AND role.occurrence_id=opened.occurrence_id AND role.role_id=opened.role_id
JOIN volunteer_people person ON person.organization_id=opened.organization_id AND person.id=opened.person_id
UNION ALL
SELECT 'correction', correction.id, correction.organization_id, o.program_id, o.location_id,
  o.title, person.display_name, correction.created_at, NULL,
  NOT EXISTS(SELECT 1 FROM volunteer_correction_resolutions resolution
    WHERE resolution.organization_id=correction.organization_id AND resolution.correction_id=correction.id)
FROM volunteer_correction_requests correction
JOIN volunteer_assignments a ON a.organization_id=correction.organization_id AND a.id=correction.assignment_id
JOIN volunteer_attendance attendance ON attendance.organization_id=a.organization_id AND attendance.assignment_id=a.id
JOIN volunteer_occurrences o ON o.organization_id=a.organization_id AND o.id=a.occurrence_id
JOIN volunteer_people person ON person.organization_id=a.organization_id AND person.id=a.person_id
UNION ALL
SELECT 'group-contact', booking.id, booking.organization_id, o.program_id, o.location_id,
  booking.name || ' · ' || o.title, NULL, o.starts_at, o.ends_at,
  (o.status='published' AND booking.released_at IS NULL AND leader.disabled_at IS NULL AND leader.email_verified_at IS NOT NULL)
FROM volunteer_group_bookings booking
JOIN volunteer_occurrences o ON o.organization_id=booking.organization_id AND o.id=booking.occurrence_id
LEFT JOIN accounts leader ON leader.id=booking.leader_account_id;
