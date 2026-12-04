-- Separate storage prevents the ordinary volunteer, roster, and audit reads
-- from inheriting access to case narratives or reporter identities.
CREATE TABLE incident_reviewer_events (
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
CREATE VIEW incident_eligible_reviewers AS
SELECT m.organization_id,m.id AS membership_id,m.version AS membership_version,m.account_id
FROM organization_memberships m
JOIN accounts a ON a.id=m.account_id AND a.disabled_at IS NULL AND a.email_verified_at IS NOT NULL
WHERE m.state='active' AND m.preset='admin'
  AND EXISTS(SELECT 1 FROM passkey_credentials p WHERE p.account_id=m.account_id AND p.disabled_at IS NULL);
CREATE VIEW incident_current_reviewers AS
SELECT e.organization_id,m.membership_id,m.account_id
FROM incident_reviewer_events e
JOIN incident_eligible_reviewers m
  ON m.membership_id=e.membership_id AND m.organization_id=e.organization_id AND m.membership_version=e.membership_version
WHERE e.version=(SELECT max(version) FROM incident_reviewer_events WHERE organization_id=e.organization_id);


CREATE TABLE incident_reports (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  id TEXT NOT NULL,
  reporter_account_id TEXT NOT NULL REFERENCES accounts(id),
  reporter_transport TEXT NOT NULL CHECK(reporter_transport IN ('browser','desktop')),
  facts TEXT NOT NULL CHECK(length(facts) BETWEEN 1 AND 2000),
  occurred_at INTEGER,
  reported_at INTEGER NOT NULL,
  request_key TEXT NOT NULL,
  PRIMARY KEY(organization_id,id),
  UNIQUE(organization_id,reporter_account_id,request_key),
  CHECK(occurred_at IS NULL OR occurred_at <= reported_at)
);
CREATE INDEX incident_reports_queue ON incident_reports(organization_id,reported_at,id);
CREATE TABLE incident_reviews (
  organization_id TEXT NOT NULL,
  incident_id TEXT NOT NULL,
  reviewer_account_id TEXT NOT NULL REFERENCES accounts(id),
  assessment TEXT NOT NULL CHECK(length(assessment) BETWEEN 1 AND 1000),
  reviewed_at INTEGER NOT NULL,
  request_key TEXT NOT NULL,
  PRIMARY KEY(organization_id,incident_id),
  UNIQUE(organization_id,reviewer_account_id,request_key),
  FOREIGN KEY(organization_id,incident_id) REFERENCES incident_reports(organization_id,id)
);
CREATE TRIGGER incident_reviewer_events_no_update BEFORE UPDATE ON incident_reviewer_events
BEGIN SELECT RAISE(ABORT,'incident_reviewer_event_immutable'); END;
CREATE TRIGGER incident_reviewer_events_no_delete BEFORE DELETE ON incident_reviewer_events
BEGIN SELECT RAISE(ABORT,'incident_reviewer_event_immutable'); END;
CREATE TRIGGER incident_reports_no_update BEFORE UPDATE ON incident_reports
BEGIN SELECT RAISE(ABORT,'incident_report_immutable'); END;
CREATE TRIGGER incident_reports_no_delete BEFORE DELETE ON incident_reports
BEGIN SELECT RAISE(ABORT,'incident_report_immutable'); END;
CREATE TRIGGER incident_reviews_no_update BEFORE UPDATE ON incident_reviews
BEGIN SELECT RAISE(ABORT,'incident_review_immutable'); END;
CREATE TRIGGER incident_reviews_no_delete BEFORE DELETE ON incident_reviews
BEGIN SELECT RAISE(ABORT,'incident_review_immutable'); END;
