-- A private invitation delegates one published role to one verified contact.
-- Declared roster identities and assigned accounts remain tenant-scoped.
CREATE TABLE volunteer_portal_invitations (
  id TEXT PRIMARY KEY,
  token_digest TEXT NOT NULL UNIQUE CHECK (length(token_digest) = 64),
  organization_id TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  contact_proof TEXT NOT NULL CHECK (length(contact_proof) = 43),
  issuer_membership_id TEXT NOT NULL,
  issuer_membership_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  revoked_at INTEGER,
  account_id TEXT REFERENCES accounts(id),
  assignment_id TEXT,
  CHECK ((account_id IS NULL) = (assignment_id IS NULL)),
  CHECK (revoked_at IS NULL OR assignment_id IS NULL),
  FOREIGN KEY (organization_id, occurrence_id, role_id) REFERENCES volunteer_role_requirements(organization_id, occurrence_id, role_id),
  FOREIGN KEY (organization_id, person_id) REFERENCES volunteer_people(organization_id, id),
  FOREIGN KEY (issuer_membership_id, organization_id) REFERENCES organization_memberships(id, organization_id),
  FOREIGN KEY (organization_id, assignment_id) REFERENCES volunteer_assignments(organization_id, id)
);
CREATE UNIQUE INDEX volunteer_portal_assignment ON volunteer_portal_invitations(organization_id, assignment_id)
  WHERE assignment_id IS NOT NULL;
CREATE UNIQUE INDEX volunteer_portal_one_pending ON volunteer_portal_invitations(organization_id, occurrence_id, role_id, person_id)
  WHERE assignment_id IS NULL AND revoked_at IS NULL;
CREATE INDEX volunteer_portal_account ON volunteer_portal_invitations(account_id, organization_id, assignment_id)
  WHERE assignment_id IS NOT NULL;
CREATE UNIQUE INDEX volunteer_portal_account_placement ON volunteer_portal_invitations(organization_id, occurrence_id, account_id)
  WHERE assignment_id IS NOT NULL;
