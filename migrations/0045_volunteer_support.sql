-- Request scope and its initial verified account remain fixed. Updates are
-- append-only so internal notes never become part of a volunteer message.
CREATE TABLE volunteer_support_requests (
  organization_id TEXT NOT NULL,
  id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  volunteer_account_id TEXT NOT NULL REFERENCES accounts(id),
  placement_id TEXT NOT NULL,
  opened_by TEXT NOT NULL REFERENCES accounts(id),
  session_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('portal','phone','in_person')),
  concern TEXT NOT NULL CHECK(length(trim(concern)) BETWEEN 1 AND 600),
  opened_at INTEGER NOT NULL,
  request_key TEXT NOT NULL,
  PRIMARY KEY(organization_id,id),
  UNIQUE(organization_id,opened_by,request_key),
  FOREIGN KEY(organization_id,placement_id) REFERENCES volunteer_assignments(organization_id,id),
  FOREIGN KEY(organization_id,person_id) REFERENCES volunteer_people(organization_id,id),
  FOREIGN KEY(organization_id,program_id) REFERENCES programs(organization_id,id),
  FOREIGN KEY(organization_id,location_id) REFERENCES locations(organization_id,id),
  FOREIGN KEY(session_id,opened_by) REFERENCES sessions(id,account_id)
);
CREATE INDEX volunteer_support_scope ON volunteer_support_requests(organization_id,program_id,location_id,person_id,opened_at DESC);
CREATE INDEX volunteer_support_volunteer ON volunteer_support_requests(volunteer_account_id,opened_at DESC);

CREATE TABLE volunteer_support_updates (
  organization_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version >= 2),
  actor_account_id TEXT NOT NULL REFERENCES accounts(id),
  session_id TEXT NOT NULL,
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('volunteer','staff')),
  state TEXT NOT NULL CHECK(state IN ('open','in_progress','awaiting_volunteer','resolved','closed')),
  assignee_id TEXT,
  due_at INTEGER CHECK(due_at IS NULL OR due_at >= 0),
  next_action TEXT CHECK(next_action IS NULL OR length(next_action) BETWEEN 1 AND 240),
  message TEXT CHECK(message IS NULL OR length(message) BETWEEN 1 AND 600),
  internal_note TEXT CHECK(internal_note IS NULL OR length(internal_note) BETWEEN 1 AND 600),
  created_at INTEGER NOT NULL,
  request_key TEXT NOT NULL,
  digest TEXT NOT NULL CHECK(length(digest)=64),
  CHECK(actor_kind='staff' OR (message IS NOT NULL AND internal_note IS NULL)),
  PRIMARY KEY(organization_id,request_id,version),
  UNIQUE(organization_id,request_id,actor_account_id,request_key),
  FOREIGN KEY(organization_id,request_id) REFERENCES volunteer_support_requests(organization_id,id),
  FOREIGN KEY(assignee_id,organization_id) REFERENCES organization_memberships(id,organization_id),
  FOREIGN KEY(session_id,actor_account_id) REFERENCES sessions(id,account_id)
);

CREATE TRIGGER volunteer_support_request_no_update BEFORE UPDATE ON volunteer_support_requests
BEGIN SELECT RAISE(ABORT,'volunteer_support_request_immutable'); END;
CREATE TRIGGER volunteer_support_request_no_delete BEFORE DELETE ON volunteer_support_requests
BEGIN SELECT RAISE(ABORT,'volunteer_support_request_immutable'); END;
CREATE TRIGGER volunteer_support_update_no_update BEFORE UPDATE ON volunteer_support_updates
BEGIN SELECT RAISE(ABORT,'volunteer_support_update_immutable'); END;
CREATE TRIGGER volunteer_support_update_no_delete BEFORE DELETE ON volunteer_support_updates
BEGIN SELECT RAISE(ABORT,'volunteer_support_update_immutable'); END;
