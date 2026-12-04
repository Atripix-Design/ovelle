-- Intake decisions belong to a submission. They do not grant readiness, reserve places or alter the submitted form.
CREATE TABLE volunteer_intake_review_events (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  id TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  applicant_account_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('next_step','declined')),
  message TEXT NOT NULL CHECK (length(trim(message)) BETWEEN 1 AND 500),
  actor_account_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 16 AND 128 AND idempotency_key NOT GLOB '*[^A-Za-z0-9_-]*'),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id,id),
  UNIQUE (organization_id,actor_account_id,idempotency_key),
  FOREIGN KEY (listing_id,applicant_account_id) REFERENCES volunteer_recruitment_applications(listing_id,account_id),
  FOREIGN KEY (session_id,actor_account_id) REFERENCES sessions(id,account_id)
);
CREATE INDEX volunteer_intake_review_by_application ON volunteer_intake_review_events(organization_id,listing_id,applicant_account_id);
CREATE TRIGGER volunteer_intake_review_tenant BEFORE INSERT ON volunteer_intake_review_events
WHEN NOT EXISTS (SELECT 1 FROM volunteer_recruitment_listings WHERE id=NEW.listing_id AND organization_id=NEW.organization_id)
BEGIN SELECT RAISE(ABORT,'intake_review_wrong_organization'); END;
CREATE TRIGGER volunteer_intake_review_no_update BEFORE UPDATE ON volunteer_intake_review_events
BEGIN SELECT RAISE(ABORT,'immutable_volunteer_intake_review'); END;
CREATE TRIGGER volunteer_intake_review_no_delete BEFORE DELETE ON volunteer_intake_review_events
BEGIN SELECT RAISE(ABORT,'immutable_volunteer_intake_review'); END;

CREATE VIEW volunteer_recruitment_review_state AS
SELECT listing.organization_id, listing.occurrence_id, application.listing_id, application.account_id AS applicant_account_id,
  application.applied_at, listing.listed,
  event.id AS decision_id, event.outcome, event.message, event.actor_account_id, event.created_at,
  EXISTS(SELECT 1 FROM volunteer_portal_invitations invitation
    JOIN volunteer_assignments assignment ON assignment.organization_id=invitation.organization_id AND assignment.id=invitation.assignment_id
    WHERE invitation.organization_id=listing.organization_id AND invitation.occurrence_id=listing.occurrence_id
      AND invitation.account_id=application.account_id AND assignment.status='confirmed') AS confirmed
FROM volunteer_recruitment_applications application
JOIN volunteer_recruitment_listings listing ON listing.id=application.listing_id
LEFT JOIN volunteer_intake_review_events event ON event.rowid=(SELECT prior.rowid FROM volunteer_intake_review_events prior
  WHERE prior.organization_id=listing.organization_id AND prior.listing_id=listing.id AND prior.applicant_account_id=application.account_id
  ORDER BY prior.rowid DESC LIMIT 1);

CREATE TABLE staff_continuity_events_next (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  id TEXT NOT NULL,
  occurrence_id TEXT,
  submission_id TEXT,
  readiness_open_event_id TEXT,
  correction_id TEXT,
  group_booking_id TEXT,
  intake_listing_id TEXT,
  intake_account_id TEXT,
  work_kind TEXT GENERATED ALWAYS AS (CASE
    WHEN occurrence_id IS NOT NULL THEN 'shift'
    WHEN submission_id IS NOT NULL THEN 'hours'
    WHEN readiness_open_event_id IS NOT NULL THEN 'onboarding'
    WHEN correction_id IS NOT NULL THEN 'correction'
    WHEN group_booking_id IS NOT NULL THEN 'group-contact'
    ELSE 'intake' END) VIRTUAL,
  work_id TEXT GENERATED ALWAYS AS (coalesce(occurrence_id,submission_id,readiness_open_event_id,correction_id,group_booking_id,json_array(intake_listing_id,intake_account_id))) VIRTUAL,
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
    + (correction_id IS NOT NULL) + (group_booking_id IS NOT NULL) + (intake_listing_id IS NOT NULL) = 1),
  CHECK ((intake_listing_id IS NULL) = (intake_account_id IS NULL)),
  CHECK ((recipient_membership_id IS NULL AND recipient_membership_version IS NULL AND expires_at IS NULL) OR
    (recipient_membership_id IS NOT NULL AND recipient_membership_version IS NOT NULL AND recipient_membership_version >= 1
      AND expires_at IS NOT NULL AND expires_at > created_at AND expires_at <= created_at + 2592000000)),
  FOREIGN KEY (organization_id,occurrence_id) REFERENCES volunteer_occurrences(organization_id,id),
  FOREIGN KEY (organization_id,submission_id) REFERENCES volunteer_hours_submissions(organization_id,id),
  FOREIGN KEY (organization_id,readiness_open_event_id) REFERENCES volunteer_readiness_open_events(organization_id,id),
  FOREIGN KEY (organization_id,correction_id) REFERENCES volunteer_correction_requests(organization_id,id),
  FOREIGN KEY (organization_id,group_booking_id) REFERENCES volunteer_group_bookings(organization_id,id),
  FOREIGN KEY (intake_listing_id,intake_account_id) REFERENCES volunteer_recruitment_applications(listing_id,account_id),
  FOREIGN KEY (source_membership_id,organization_id) REFERENCES organization_memberships(id,organization_id),
  FOREIGN KEY (recipient_membership_id,organization_id) REFERENCES organization_memberships(id,organization_id),
  FOREIGN KEY (session_id,actor_account_id) REFERENCES sessions(id,account_id)
);
INSERT INTO staff_continuity_events_next(organization_id,id,occurrence_id,submission_id,readiness_open_event_id,correction_id,group_booking_id,source_membership_id,recipient_membership_id,
  recipient_membership_version,expires_at,actor_account_id,session_id,request_id,idempotency_key,request_digest,created_at)
SELECT organization_id,id,occurrence_id,submission_id,readiness_open_event_id,correction_id,group_booking_id,source_membership_id,recipient_membership_id,
  recipient_membership_version,expires_at,actor_account_id,session_id,request_id,idempotency_key,request_digest,created_at FROM staff_continuity_events ORDER BY rowid;
DROP TABLE staff_continuity_events;
ALTER TABLE staff_continuity_events_next RENAME TO staff_continuity_events;
CREATE INDEX staff_continuity_work_history ON staff_continuity_events(organization_id,work_kind,work_id);
CREATE TRIGGER staff_continuity_intake_tenant BEFORE INSERT ON staff_continuity_events
WHEN NEW.intake_listing_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM volunteer_recruitment_listings WHERE id=NEW.intake_listing_id AND organization_id=NEW.organization_id)
BEGIN SELECT RAISE(ABORT,'staff_continuity_wrong_organization'); END;
CREATE TRIGGER staff_continuity_no_update BEFORE UPDATE ON staff_continuity_events
BEGIN SELECT RAISE(ABORT,'staff_continuity_immutable'); END;
CREATE TRIGGER staff_continuity_no_delete BEFORE DELETE ON staff_continuity_events
BEGIN SELECT RAISE(ABORT,'staff_continuity_immutable'); END;

CREATE VIEW staff_continuity_intake_work AS
SELECT 'intake' AS kind, json_array(review.listing_id,review.applicant_account_id) AS work_id,
  review.organization_id, o.program_id, o.location_id, o.title, person.display_name AS volunteer_name, review.applied_at AS activity_at,
  o.starts_at AS closes_at, (o.status='published' AND review.confirmed=0 AND review.decision_id IS NULL) AS open_status
FROM volunteer_recruitment_review_state review
JOIN volunteer_occurrences o ON o.organization_id=review.organization_id AND o.id=review.occurrence_id
JOIN accounts person ON person.id=review.applicant_account_id;
