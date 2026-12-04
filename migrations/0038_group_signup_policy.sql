ALTER TABLE volunteer_group_signup_links ADD COLUMN cutoff_minutes INTEGER NOT NULL DEFAULT 0
  CHECK (cutoff_minutes BETWEEN 0 AND 10080);
CREATE TRIGGER volunteer_group_signup_cutoff_no_update BEFORE UPDATE OF cutoff_minutes ON volunteer_group_signup_links
WHEN OLD.cutoff_minutes<>NEW.cutoff_minutes
BEGIN SELECT RAISE(ABORT,'group_signup_cutoff_immutable'); END;

CREATE TABLE organization_group_signup_policies (
  organization_id TEXT PRIMARY KEY REFERENCES organizations(id),
  cutoff_minutes INTEGER NOT NULL CHECK (cutoff_minutes BETWEEN 0 AND 10080),
  version INTEGER NOT NULL CHECK (version > 0)
);

CREATE TABLE organization_group_signup_policy_events (
  organization_id TEXT NOT NULL REFERENCES organization_group_signup_policies(organization_id),
  version INTEGER NOT NULL,
  previous_cutoff_minutes INTEGER NOT NULL,
  cutoff_minutes INTEGER NOT NULL,
  actor_account_id TEXT NOT NULL REFERENCES accounts(id),
  session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id, version),
  UNIQUE (organization_id, actor_account_id, idempotency_key),
  FOREIGN KEY (session_id, actor_account_id) REFERENCES sessions(id, account_id)
);
CREATE TRIGGER organization_group_signup_policy_events_no_update BEFORE UPDATE ON organization_group_signup_policy_events
BEGIN SELECT RAISE(ABORT,'organization_group_signup_policy_event_immutable'); END;
CREATE TRIGGER organization_group_signup_policy_events_no_delete BEFORE DELETE ON organization_group_signup_policy_events
BEGIN SELECT RAISE(ABORT,'organization_group_signup_policy_event_immutable'); END;
