-- Internal only: these transactions grant no session and have no public route.
CREATE TABLE password_reset_transactions (
  token_digest TEXT PRIMARY KEY NOT NULL CHECK(length(token_digest)=64 AND token_digest NOT GLOB '*[^0-9a-f]*'),
  binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64 AND binding_digest NOT GLOB '*[^0-9a-f]*'),
  email TEXT NOT NULL CHECK(email=lower(trim(email)) AND length(email) BETWEEN 3 AND 254),
  account_id TEXT REFERENCES accounts(id),
  credential_version INTEGER,
  security_version INTEGER,
  contact_digest TEXT CHECK(contact_digest IS NULL OR (length(contact_digest)=64 AND contact_digest NOT GLOB '*[^0-9a-f]*')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at=created_at+900000),
  verified_at INTEGER,
  consumed_at INTEGER,
  CHECK((account_id IS NULL AND credential_version IS NULL AND security_version IS NULL AND contact_digest IS NULL)
     OR (account_id IS NOT NULL AND credential_version IS NOT NULL AND credential_version>=1 AND security_version IS NOT NULL AND security_version>=1 AND contact_digest IS NOT NULL)),
  CHECK(verified_at IS NULL OR (verified_at>=created_at AND verified_at<expires_at AND account_id IS NOT NULL)),
  CHECK(consumed_at IS NULL OR (verified_at IS NOT NULL AND consumed_at>=verified_at AND consumed_at<expires_at)),
  FOREIGN KEY(account_id,credential_version) REFERENCES password_credential_records(account_id,version)
);
CREATE INDEX password_reset_expiry ON password_reset_transactions(expires_at);
CREATE TRIGGER password_reset_immutable BEFORE UPDATE ON password_reset_transactions
WHEN NEW.token_digest!=OLD.token_digest OR NEW.binding_digest!=OLD.binding_digest OR NEW.email!=OLD.email
 OR NEW.account_id IS NOT OLD.account_id OR NEW.credential_version IS NOT OLD.credential_version OR NEW.security_version IS NOT OLD.security_version
 OR NEW.contact_digest IS NOT OLD.contact_digest OR NEW.created_at!=OLD.created_at OR NEW.expires_at!=OLD.expires_at
 OR (OLD.verified_at IS NOT NULL AND NEW.verified_at IS NOT OLD.verified_at)
 OR (OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS NOT OLD.consumed_at)
BEGIN SELECT RAISE(ABORT,'password_reset_immutable'); END;

CREATE TABLE password_reset_events (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  from_version INTEGER NOT NULL,
  to_version INTEGER NOT NULL CHECK(to_version=from_version+1),
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(account_id,from_version) REFERENCES password_credential_records(account_id,version),
  FOREIGN KEY(account_id,to_version) REFERENCES password_credential_records(account_id,version)
);
CREATE TRIGGER password_reset_events_no_update BEFORE UPDATE ON password_reset_events BEGIN SELECT RAISE(ABORT,'password_reset_audit_append_only'); END;
CREATE TRIGGER password_reset_events_no_delete BEFORE DELETE ON password_reset_events BEGIN SELECT RAISE(ABORT,'password_reset_audit_append_only'); END;
