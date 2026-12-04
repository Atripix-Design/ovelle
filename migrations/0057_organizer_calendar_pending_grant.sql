-- A provider grant can list calendars during setup. It never authorizes
-- the delivery worker until an owner completes calendar selection.
CREATE TABLE volunteer_calendar_pending_grants (
  id TEXT PRIMARY KEY NOT NULL CHECK(length(id)=43),
  state_digest TEXT NOT NULL UNIQUE REFERENCES volunteer_calendar_oauth_transactions(state_digest),
  identity_id TEXT NOT NULL REFERENCES external_identities(id),
  identity_version INTEGER NOT NULL CHECK(identity_version>=1),
  identity_connection_version INTEGER NOT NULL CHECK(identity_connection_version>=1),
  key_version TEXT NOT NULL CHECK(length(key_version) BETWEEN 1 AND 200),
  ciphertext TEXT CHECK(length(ciphertext) BETWEEN 40 AND 48000),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>created_at AND expires_at<=created_at+300000),
  revoked_at INTEGER CHECK(revoked_at>=created_at AND revoked_at<expires_at),
  consumed_at INTEGER CHECK(consumed_at>=created_at AND consumed_at<expires_at),
  CHECK(revoked_at IS NULL OR consumed_at IS NULL),
  CHECK((revoked_at IS NULL AND consumed_at IS NULL) = (ciphertext IS NOT NULL))
);

CREATE INDEX volunteer_calendar_pending_grant_expiry ON volunteer_calendar_pending_grants(expires_at);
