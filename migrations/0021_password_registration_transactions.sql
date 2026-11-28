-- Internal registration binding only; no HTTP route consumes these rows.
CREATE TABLE password_registration_transactions (
  token_digest TEXT PRIMARY KEY NOT NULL CHECK(length(token_digest)=64 AND token_digest NOT GLOB '*[^0-9a-f]*'),
  binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64 AND binding_digest NOT GLOB '*[^0-9a-f]*'),
  account_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  setup_id TEXT NOT NULL CHECK(length(setup_id) BETWEEN 1 AND 64 AND setup_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at=created_at+300000),
  consumed_at INTEGER,
  FOREIGN KEY(session_id,account_id) REFERENCES sessions(id,account_id)
);
CREATE INDEX password_registration_expiry ON password_registration_transactions(expires_at);
CREATE TRIGGER password_registration_immutable BEFORE UPDATE ON password_registration_transactions
WHEN NEW.token_digest!=OLD.token_digest OR NEW.binding_digest!=OLD.binding_digest OR NEW.account_id!=OLD.account_id
 OR NEW.session_id!=OLD.session_id OR NEW.setup_id!=OLD.setup_id OR NEW.created_at!=OLD.created_at OR NEW.expires_at!=OLD.expires_at
 OR OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL OR NEW.consumed_at<NEW.created_at OR NEW.consumed_at>=NEW.expires_at
BEGIN SELECT RAISE(ABORT,'password_registration_immutable'); END;
