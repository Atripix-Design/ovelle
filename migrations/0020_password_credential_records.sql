-- Internal groundwork only. No route accepts or authenticates these records.
-- Setup identifiers and record format are server-selected protocol versions.
CREATE TABLE password_credential_records (
  account_id TEXT NOT NULL REFERENCES accounts(id),
  version INTEGER NOT NULL CHECK(typeof(version)='integer' AND version BETWEEN 1 AND 9007199254740991),
  protocol TEXT NOT NULL CHECK(protocol='opaque-v1'),
  setup_id TEXT NOT NULL CHECK(length(setup_id) BETWEEN 1 AND 64 AND setup_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  registration_record TEXT NOT NULL CHECK(length(registration_record)=256 AND registration_record NOT GLOB '*[^A-Za-z0-9_-]*'),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(account_id,version)
);
CREATE TRIGGER password_credential_record_no_update BEFORE UPDATE ON password_credential_records
BEGIN SELECT RAISE(ABORT,'password_credential_immutable'); END;
CREATE TRIGGER password_credential_record_no_delete BEFORE DELETE ON password_credential_records
BEGIN SELECT RAISE(ABORT,'password_credential_retention'); END;

-- An eventual reset may append a version and move this pointer atomically;
-- history remains intact. No reset or authentication service is enabled here.
CREATE TABLE password_credential_active (
  account_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(id),
  version INTEGER NOT NULL,
  FOREIGN KEY(account_id,version) REFERENCES password_credential_records(account_id,version)
);
CREATE TRIGGER password_credential_active_initial BEFORE INSERT ON password_credential_active
WHEN NEW.version!=1
BEGIN SELECT RAISE(ABORT,'password_credential_initial_version'); END;
CREATE TRIGGER password_credential_active_version BEFORE UPDATE ON password_credential_active
WHEN NEW.account_id!=OLD.account_id OR NEW.version!=OLD.version+1
BEGIN SELECT RAISE(ABORT,'password_credential_version'); END;
CREATE TRIGGER password_credential_active_no_delete BEFORE DELETE ON password_credential_active
BEGIN SELECT RAISE(ABORT,'password_credential_retention'); END;

CREATE TABLE password_credential_events (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  session_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action='password.register'),
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(session_id,account_id) REFERENCES sessions(id,account_id)
);
CREATE TRIGGER password_credential_event_no_update BEFORE UPDATE ON password_credential_events
BEGIN SELECT RAISE(ABORT,'password_credential_audit_append_only'); END;
CREATE TRIGGER password_credential_event_no_delete BEFORE DELETE ON password_credential_events
BEGIN SELECT RAISE(ABORT,'password_credential_audit_append_only'); END;
