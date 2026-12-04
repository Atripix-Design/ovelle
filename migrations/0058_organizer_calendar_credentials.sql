-- Durable credentials are sealed for exactly one organizer epoch and calendar.
-- Replacement retires the predecessor and removes its reusable secret.
CREATE TABLE volunteer_calendar_organizer_credentials (
  connection_id TEXT PRIMARY KEY NOT NULL CHECK(length(connection_id)=43),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  provider TEXT NOT NULL CHECK(provider IN ('google','microsoft')),
  calendar_id TEXT NOT NULL CHECK(length(calendar_id) BETWEEN 1 AND 1024),
  organizer_epoch INTEGER NOT NULL CHECK(organizer_epoch>=1),
  client_id TEXT NOT NULL CHECK(length(client_id) BETWEEN 1 AND 1024),
  configuration_version INTEGER NOT NULL CHECK(configuration_version>=1),
  identity_id TEXT NOT NULL REFERENCES external_identities(id),
  identity_version INTEGER NOT NULL CHECK(identity_version>=1),
  identity_connection_version INTEGER NOT NULL CHECK(identity_connection_version>=1),
  key_version TEXT NOT NULL CHECK(length(key_version) BETWEEN 1 AND 200),
  ciphertext TEXT CHECK(length(ciphertext) BETWEEN 40 AND 24000),
  created_at INTEGER NOT NULL,
  retired_at INTEGER CHECK(retired_at>=created_at),
  CHECK((retired_at IS NULL) = (ciphertext IS NOT NULL)),
  UNIQUE(organization_id,organizer_epoch)
);
