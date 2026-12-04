-- This transaction can authorize a calendar connection only. The browser
-- binding derives the nonce and PKCE verifier, so D1 keeps only digests.
CREATE TABLE volunteer_calendar_oauth_transactions (
  state_digest TEXT PRIMARY KEY NOT NULL CHECK(length(state_digest)=64 AND state_digest NOT GLOB '*[^0-9a-f]*'),
  binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64 AND binding_digest NOT GLOB '*[^0-9a-f]*'),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  organization_version INTEGER NOT NULL CHECK(organization_version>=1),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  session_id TEXT NOT NULL REFERENCES sessions(id),
  provider TEXT NOT NULL CHECK(provider IN ('google','microsoft')),
  client_id TEXT NOT NULL CHECK(length(client_id) BETWEEN 1 AND 1024),
  configuration_version INTEGER NOT NULL CHECK(configuration_version>=1),
  callback_uri TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at=created_at+300000),
  claimed_at INTEGER CHECK(claimed_at>=created_at AND claimed_at<expires_at)
);

CREATE INDEX volunteer_calendar_oauth_expiry ON volunteer_calendar_oauth_transactions(expires_at);

CREATE TRIGGER volunteer_calendar_oauth_claim_only BEFORE UPDATE ON volunteer_calendar_oauth_transactions
WHEN NEW.state_digest IS NOT OLD.state_digest OR NEW.binding_digest IS NOT OLD.binding_digest
  OR NEW.organization_id IS NOT OLD.organization_id OR NEW.organization_version IS NOT OLD.organization_version
  OR NEW.account_id IS NOT OLD.account_id OR NEW.session_id IS NOT OLD.session_id
  OR NEW.provider IS NOT OLD.provider OR NEW.client_id IS NOT OLD.client_id
  OR NEW.configuration_version IS NOT OLD.configuration_version OR NEW.callback_uri IS NOT OLD.callback_uri
  OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at
  OR OLD.claimed_at IS NOT NULL OR NEW.claimed_at IS NULL
BEGIN SELECT RAISE(ABORT,'volunteer_calendar_oauth_claim_only'); END;
