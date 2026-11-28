-- Internal only: no password login routes are enabled by this migration.
CREATE TABLE password_login_transactions (
  token_digest TEXT PRIMARY KEY NOT NULL CHECK(length(token_digest)=64 AND token_digest NOT GLOB '*[^0-9a-f]*'),
  binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64 AND binding_digest NOT GLOB '*[^0-9a-f]*'),
  account_id TEXT REFERENCES accounts(id),
  credential_version INTEGER,
  account_security_version INTEGER,
  setup_id TEXT NOT NULL CHECK(length(setup_id) BETWEEN 1 AND 64 AND setup_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  setup_digest TEXT NOT NULL CHECK(length(setup_digest)=64 AND setup_digest NOT GLOB '*[^0-9a-f]*'),
  attempt_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at=created_at+300000),
  consumed_at INTEGER,
  CHECK((account_id IS NULL AND credential_version IS NULL AND account_security_version IS NULL)
     OR (account_id IS NOT NULL AND credential_version IS NOT NULL AND credential_version>=1
       AND account_security_version IS NOT NULL AND account_security_version>=1)),
  FOREIGN KEY(account_id,credential_version) REFERENCES password_credential_records(account_id,version)
);
CREATE INDEX password_login_expiry ON password_login_transactions(expires_at);
CREATE TRIGGER password_login_immutable BEFORE UPDATE ON password_login_transactions
WHEN NEW.token_digest!=OLD.token_digest OR NEW.binding_digest!=OLD.binding_digest OR NEW.account_id IS NOT OLD.account_id
 OR NEW.credential_version IS NOT OLD.credential_version OR NEW.account_security_version IS NOT OLD.account_security_version
 OR NEW.setup_id!=OLD.setup_id OR NEW.setup_digest!=OLD.setup_digest OR NEW.attempt_id!=OLD.attempt_id
 OR NEW.created_at!=OLD.created_at OR NEW.expires_at!=OLD.expires_at OR OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL
 OR NEW.consumed_at<NEW.created_at OR NEW.consumed_at>=NEW.expires_at
BEGIN SELECT RAISE(ABORT,'password_login_immutable'); END;
