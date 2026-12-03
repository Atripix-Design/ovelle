CREATE TABLE volunteer_group_signup_links (
  organization_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  id TEXT NOT NULL UNIQUE,
  token_digest TEXT NOT NULL UNIQUE CHECK(length(token_digest)=64),
  issuer_membership_id TEXT NOT NULL,
  issuer_membership_version INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
  PRIMARY KEY(organization_id,booking_id,id),
  FOREIGN KEY(organization_id,booking_id) REFERENCES volunteer_group_bookings(organization_id,id),
  FOREIGN KEY(issuer_membership_id,organization_id) REFERENCES organization_memberships(id,organization_id)
);
CREATE INDEX volunteer_group_signup_booking ON volunteer_group_signup_links(organization_id,booking_id,revoked_at,expires_at);

CREATE TABLE volunteer_group_signup_requests (
  id TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  link_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  created_at INTEGER NOT NULL,
  placement_id TEXT UNIQUE REFERENCES volunteer_portal_invitations(id),
  PRIMARY KEY(organization_id,booking_id,account_id),
  FOREIGN KEY(organization_id,booking_id,link_id) REFERENCES volunteer_group_signup_links(organization_id,booking_id,id)
);

CREATE INDEX volunteer_group_signup_pending ON volunteer_group_signup_requests(link_id,created_at,id)
  WHERE placement_id IS NULL;

-- A leader can ask the coordinator to release unused holds. Authority to release
-- and the release receipt stay with the existing staff command.
CREATE TABLE volunteer_group_release_requests (
  organization_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  requested_at INTEGER NOT NULL,
  PRIMARY KEY(organization_id,booking_id,account_id),
  FOREIGN KEY(organization_id,booking_id) REFERENCES volunteer_group_bookings(organization_id,id)
);
