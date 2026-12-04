-- One organizer identity per organization. The trusted OAuth adapter owns
-- credentials and vouches for the account and provider calendar identifiers.
CREATE TABLE volunteer_calendar_organizers (
  organization_id TEXT PRIMARY KEY REFERENCES organizations(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  provider TEXT NOT NULL CHECK (provider IN ('google', 'microsoft')),
  connection_id TEXT NOT NULL CHECK (length(connection_id) BETWEEN 1 AND 256),
  calendar_id TEXT NOT NULL CHECK (length(calendar_id) BETWEEN 1 AND 1024),
  state TEXT NOT NULL CHECK (state IN ('inactive', 'active', 'draining', 'authorization_lost')),
  epoch INTEGER NOT NULL CHECK (epoch >= 1),
  version INTEGER NOT NULL CHECK (version >= 1)
);

-- Consent belongs to the verified mailbox and the volunteer's organization.
-- A mailbox change does not carry existing consent to the new address.
CREATE TABLE volunteer_calendar_invitation_consents (
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  email TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  PRIMARY KEY (organization_id, account_id)
);

-- Delivery state is separate from attendance and roster history. An organizer
-- replacement retains its predecessor’s event identities in the old epoch.
CREATE TABLE volunteer_calendar_invitation_deliveries (
  organization_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,
  organizer_epoch INTEGER NOT NULL CHECK (organizer_epoch >= 1),
  remote_event_id TEXT,
  remote_starts_at INTEGER,
  delivered_sequence INTEGER NOT NULL DEFAULT -1 CHECK (delivered_sequence >= -1),
  delivered_email TEXT,
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
  create_pending INTEGER NOT NULL DEFAULT 0 CHECK (create_pending IN (0, 1)),
  lease_id TEXT,
  lease_until INTEGER,
  retry_after INTEGER NOT NULL DEFAULT 0,
  CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
  CHECK ((remote_starts_at IS NOT NULL) = (remote_event_id IS NOT NULL OR create_pending=1)),
  PRIMARY KEY (organization_id, organizer_epoch, assignment_id),
  FOREIGN KEY (organization_id, assignment_id) REFERENCES volunteer_assignments(organization_id, id),
  FOREIGN KEY (organization_id) REFERENCES volunteer_calendar_organizers(organization_id)
);
