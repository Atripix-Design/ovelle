-- Internal email proof only; no public route creates accounts from these rows.
CREATE TABLE password_signup_transactions (
  token_digest TEXT PRIMARY KEY NOT NULL CHECK(length(token_digest)=64 AND token_digest NOT GLOB '*[^0-9a-f]*'),
  binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64 AND binding_digest NOT GLOB '*[^0-9a-f]*'),
  email TEXT NOT NULL CHECK(email=lower(trim(email)) AND length(email) BETWEEN 3 AND 254),
  display_name TEXT NOT NULL CHECK(length(trim(display_name)) BETWEEN 1 AND 120),
  account_id TEXT NOT NULL,
  contact_digest TEXT CHECK(contact_digest IS NULL OR (length(contact_digest)=64 AND contact_digest NOT GLOB '*[^0-9a-f]*')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at=created_at+900000),
  verified_at INTEGER,
  consumed_at INTEGER,
  CHECK(verified_at IS NULL OR (verified_at>=created_at AND verified_at<expires_at AND contact_digest IS NOT NULL)),
  CHECK(consumed_at IS NULL OR (verified_at IS NOT NULL AND consumed_at>=verified_at AND consumed_at<expires_at))
);
CREATE INDEX password_signup_expiry ON password_signup_transactions(expires_at);
CREATE TRIGGER password_signup_immutable BEFORE UPDATE ON password_signup_transactions
WHEN NEW.token_digest!=OLD.token_digest OR NEW.binding_digest!=OLD.binding_digest OR NEW.email!=OLD.email
 OR NEW.display_name!=OLD.display_name OR NEW.account_id!=OLD.account_id OR NEW.contact_digest IS NOT OLD.contact_digest
 OR NEW.created_at!=OLD.created_at OR NEW.expires_at!=OLD.expires_at
 OR (OLD.verified_at IS NOT NULL AND NEW.verified_at IS NOT OLD.verified_at)
 OR (OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS NOT OLD.consumed_at)
BEGIN SELECT RAISE(ABORT,'password_signup_immutable'); END;
