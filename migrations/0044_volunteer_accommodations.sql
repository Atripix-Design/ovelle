-- A reviewer assignment is independent of other restricted workflows.
CREATE TABLE accommodation_reviewer_events (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  version INTEGER NOT NULL CHECK(version > 0),
  membership_id TEXT,
  membership_version INTEGER,
  actor_account_id TEXT NOT NULL REFERENCES accounts(id),
  request_key TEXT NOT NULL,
  changed_at INTEGER NOT NULL,
  PRIMARY KEY(organization_id,version),
  UNIQUE(organization_id,actor_account_id,request_key),
  FOREIGN KEY(membership_id,organization_id) REFERENCES organization_memberships(id,organization_id),
  CHECK((membership_id IS NULL)=(membership_version IS NULL))
);
CREATE VIEW accommodation_current_reviewers AS
SELECT e.organization_id,m.membership_id,m.account_id
FROM accommodation_reviewer_events e
JOIN incident_eligible_reviewers m
  ON m.membership_id=e.membership_id AND m.organization_id=e.organization_id AND m.membership_version=e.membership_version
WHERE e.version=(SELECT max(version) FROM accommodation_reviewer_events WHERE organization_id=e.organization_id);

CREATE TABLE accommodation_requests (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  id TEXT NOT NULL,
  volunteer_account_id TEXT NOT NULL REFERENCES accounts(id),
  created_by_account_id TEXT NOT NULL REFERENCES accounts(id),
  source TEXT NOT NULL CHECK(source IN ('volunteer','staff_assisted')),
  requested_adjustment TEXT NOT NULL CHECK(length(requested_adjustment) BETWEEN 1 AND 1200),
  requested_at INTEGER NOT NULL,
  request_key TEXT NOT NULL,
  PRIMARY KEY(organization_id,id),
  UNIQUE(organization_id,created_by_account_id,request_key),
  CHECK(source<>'volunteer' OR volunteer_account_id=created_by_account_id)
);
CREATE INDEX accommodation_requests_by_volunteer ON accommodation_requests(volunteer_account_id,requested_at,id);
CREATE INDEX accommodation_requests_queue ON accommodation_requests(organization_id,requested_at,id);
CREATE TABLE accommodation_responses (
  organization_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version>0),
  reviewer_account_id TEXT NOT NULL REFERENCES accounts(id),
  decision TEXT NOT NULL CHECK(decision IN ('agreed','alternative','declined')),
  plan TEXT NOT NULL CHECK(length(plan) BETWEEN 1 AND 1200),
  responded_at INTEGER NOT NULL,
  request_key TEXT NOT NULL,
  PRIMARY KEY(organization_id,request_id,version),
  UNIQUE(organization_id,reviewer_account_id,request_key),
  FOREIGN KEY(organization_id,request_id) REFERENCES accommodation_requests(organization_id,id)
);
CREATE TRIGGER accommodation_reviewer_events_no_update BEFORE UPDATE ON accommodation_reviewer_events
BEGIN SELECT RAISE(ABORT,'accommodation_reviewer_event_immutable'); END;
CREATE TRIGGER accommodation_reviewer_events_no_delete BEFORE DELETE ON accommodation_reviewer_events
BEGIN SELECT RAISE(ABORT,'accommodation_reviewer_event_immutable'); END;
CREATE TRIGGER accommodation_requests_no_update BEFORE UPDATE ON accommodation_requests
BEGIN SELECT RAISE(ABORT,'accommodation_request_immutable'); END;
CREATE TRIGGER accommodation_requests_no_delete BEFORE DELETE ON accommodation_requests
BEGIN SELECT RAISE(ABORT,'accommodation_request_immutable'); END;
CREATE TRIGGER accommodation_responses_no_update BEFORE UPDATE ON accommodation_responses
BEGIN SELECT RAISE(ABORT,'accommodation_response_immutable'); END;
CREATE TRIGGER accommodation_responses_no_delete BEFORE DELETE ON accommodation_responses
BEGIN SELECT RAISE(ABORT,'accommodation_response_immutable'); END;
